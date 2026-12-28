// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { STUDIO_RECOVERY_KEY, createStudioRecovery } from '@/lib/roleplay-studio/recovery';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RoleplayStudioPage from './page';
import * as longMedia from '@/lib/roleplay-studio/long-media';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) =>
    <a href={href}>{children}</a>,
}));

describe('Roleplay Studio waveforms and bilingual speaker editing', () => {
  // Heavy studio suite: 11 scenarios with repeated full renders; 20s budget.
  beforeEach(() => {
    // Legacy-view coverage explicitly opts into the alternative layout.
    sessionStorage.setItem('studio-guided-view','full');
    let id = 0;
    vi.stubGlobal('crypto', { randomUUID: () => 'studio-' + ++id });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true, value: vi.fn(() => 'blob:local-audio'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true, value: vi.fn(),
    });
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  });
  afterEach(() => {
    sessionStorage.removeItem('studio-guided-view');
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const profileGroups = () => screen.getAllByRole('group', { name: /Perfil de intervención / });
  const profileGroup = () => screen.getByRole('group', { name: /Perfil de intervención / });
  const profileLabels = { doctor: 'Cliente · EN', patient: 'Hispanohablante · ES', interpreter: 'Intérprete original — excluir' } as const;
  function chooseProfile(role: keyof typeof profileLabels, index?: number) {
    fireEvent.click(within(index === undefined ? profileGroup() : profileGroups()[index])
      .getByRole('button', { name: profileLabels[role] }));
  }
  function metadata(group: HTMLElement) {
    const text = group.closest('article')?.querySelector('h3 > span')?.textContent ?? '';
    const match = text.match(/ · (Cliente|Hispanohablante|Intérprete original|Sin perfil) · (EN|ES|Idioma pendiente)$/);
    if (!match) throw new Error('Missing visible role/language: ' + text);
    const roles: Record<string, string> = { Cliente: 'doctor', Hispanohablante: 'patient', 'Intérprete original': 'interpreter', 'Sin perfil': 'unknown' };
    return { role: roles[match[1]], language: match[2] === 'Idioma pendiente' ? 'unknown' : match[2].toLowerCase() };
  }
  const roles = () => profileGroups().map(group => metadata(group).role);
  const languages = () => profileGroups().map(group => metadata(group).language);

  function selectAudio(duration = 120) {
    const { container } = render(<RoleplayStudioPage />);
    fireEvent.change(screen.getByLabelText(/Grabación original MP3/i), {
      target: { files: [new File(['ID3'], 'medical.mp3', { type: 'audio/mpeg' })] },
    });
    const player = container.querySelector('audio')!;
    Object.defineProperty(player, 'duration', { configurable: true, value: duration });
    fireEvent.loadedMetadata(player);
    return player;
  }

  it('vetoes a version reload while a local project download is being prepared', async () => {
    let rejectFingerprint!: (reason: Error) => void;
    const fingerprint = vi.spyOn(longMedia, 'fingerprintLocalMedia').mockImplementation(() =>
      new Promise<string>((_resolve, reject) => { rejectFingerprint = reject; }));
    try {
      selectAudio();
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Guardar proyecto JSON' }));
      expect(fingerprint).toHaveBeenCalled();
      const event = new Event('app:before-version-reload', { cancelable: true });
      act(() => { window.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
      await act(async () => { rejectFingerprint(new Error('No se pudo preparar el proyecto.')); });
      expect(profileGroup()).toBeTruthy();
      const next = new Event('app:before-version-reload', { cancelable: true });
      act(() => { window.dispatchEvent(next); });
      expect(next.defaultPrevented).toBe(false);
    } finally { fingerprint.mockRestore(); }
  });

  it('blocks duplicate recovery verification and version reload until the current source settles', async () => {
    localStorage.removeItem(STUDIO_RECOVERY_KEY);
    let finishOld!: (value: string) => void;
    let rejectNew!: (reason: Error) => void;
    const fingerprint = vi.spyOn(longMedia, 'fingerprintLocalMedia')
      .mockImplementationOnce(() => new Promise<string>(resolve => { finishOld = resolve; }))
      .mockImplementationOnce(() => new Promise<string>((_resolve, reject) => { rejectNew = reject; }));
    const attempt = () => {
      const event = new Event('app:before-version-reload', { cancelable: true });
      act(() => { window.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    try {
      const oldPlayer = selectAudio();
      const button = screen.getByRole('button', { name: 'Activar guardado local' });
      act(() => { fireEvent.click(button); fireEvent.click(button); });
      expect(fingerprint).toHaveBeenCalledOnce();
      expect(button).toHaveProperty('disabled', true);
      expect(attempt()).toBe(true);

      vi.mocked(URL.createObjectURL).mockReturnValueOnce('blob:replacement-recovery');
      fireEvent.change(screen.getByLabelText(/Grabación original MP3/i), {
        target: { files: [new File(['ID4'], 'replacement.mp3', { type: 'audio/mpeg' })] },
      });
      const current = document.querySelector<HTMLAudioElement>('audio[controls]')!;
      expect(current).not.toBe(oldPlayer);
      Object.defineProperty(current, 'duration', { configurable: true, value: 120 });
      fireEvent.loadedMetadata(current);
      expect(attempt()).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: 'Activar guardado local' }));
      expect(fingerprint).toHaveBeenCalledTimes(2);
      await act(async () => { finishOld('ab'.repeat(32)); });
      expect(attempt()).toBe(true);
      expect(screen.getByRole('button', { name: 'Activar guardado local' })).toHaveProperty('disabled', true);
      expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBeNull();

      await act(async () => { rejectNew(new Error('No se pudo verificar la grabación.')); });
      expect(attempt()).toBe(false);
      expect(screen.getByRole('button', { name: 'Activar guardado local' })).toHaveProperty('disabled', false);
      expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBeNull();
    } finally { cleanup(); fingerprint.mockRestore(); localStorage.removeItem(STUDIO_RECOVERY_KEY); }
  });

  it.each(['confirmation', 'topic'] as const)('does not overwrite a new editorial %s during backup verification', async change => {
    const hash = 'ab'.repeat(32);
    const raw = createStudioRecovery(3, hash, 120, [{
      id: 'old', title: 'Respaldo anterior', start: 0, end: 5,
      scriptPrompt: 'Interpretar con fidelidad', responseLimit: 120, speakerRole: 'doctor', language: 'en',
    }], new Set<string>(), undefined, 0);
    localStorage.setItem(STUDIO_RECOVERY_KEY, raw);
    let finish!: (value: string) => void;
    const fingerprint = vi.spyOn(longMedia, 'fingerprintLocalMedia')
      .mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      selectAudio();
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
      chooseProfile('doctor');
      if (change === 'confirmation') fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
      fireEvent.click(screen.getByRole('button', { name: 'Recuperar respaldo local' }));
      expect(fingerprint).toHaveBeenCalledOnce();
      let topic = '';
      if (change === 'confirmation') {
        fireEvent.click(screen.getByRole('button', { name: 'Confirmar y avanzar' }));
        expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('1/1');
      } else {
        const select = screen.getByLabelText('Tema principal') as HTMLSelectElement;
        topic = Array.from(select.options).find(option => option.value)!.value;
        fireEvent.change(select, { target: { value: topic } });
        expect(select.value).toBe(topic);
      }
      await act(async () => { finish(hash); });
      expect(screen.getByRole('status', { name: 'Estado del respaldo local' }).textContent).toContain('El proyecto cambió durante la verificación');
      expect(screen.queryByDisplayValue('Respaldo anterior')).toBeNull();
      expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe(raw);
      expect(screen.getByRole('button', { name: 'Recuperar respaldo local' })).toHaveProperty('disabled', false);
      if (change === 'confirmation') {
        expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('1/1');
      } else {
        expect(screen.getByLabelText('Tema principal')).toHaveProperty('value', topic);
      }
    } finally { cleanup(); fingerprint.mockRestore(); localStorage.removeItem(STUDIO_RECOVERY_KEY); }
  });

  it('vetoes a version reload only while the current subtitle read is pending', async () => {
    selectAudio();
    const attempt = () => {
      const event = new Event('app:before-version-reload', { cancelable: true });
      act(() => { window.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    let resolveOld!: (value: string) => void;
    let resolveNew!: (value: string) => void;
    const oldFile = new File(['srt'], 'old.srt', { type: 'text/plain' });
    const newFile = new File(['srt'], 'new.srt', { type: 'text/plain' });
    Object.defineProperty(oldFile, 'text', { value: () => new Promise<string>(resolve => { resolveOld = resolve; }) });
    Object.defineProperty(newFile, 'text', { value: () => new Promise<string>(resolve => { resolveNew = resolve; }) });
    const input = screen.getByLabelText(/Opcional: importar tiempos de transcripción/i);
    fireEvent.change(input, { target: { files: [oldFile] } });
    expect(attempt()).toBe(true);
    fireEvent.change(input, { target: { files: [newFile] } });
    await act(async () => { resolveOld('1\n00:00:00,000 --> 00:00:02,000\nDoctor: Old turn'); });
    expect(attempt()).toBe(true);
    expect(screen.queryByText('Doctor: Old turn')).toBeNull();
    await act(async () => { resolveNew('1\n00:00:00,000 --> 00:00:02,000\nDoctor: New turn'); });
    expect(screen.getByText('Doctor: New turn')).toBeTruthy();
    expect(attempt()).toBe(false);
  });

  it('respects recovery consent and vetoes version reload when the latest backup cannot be written', async () => {
    localStorage.removeItem(STUDIO_RECOVERY_KEY);
    const fingerprint = vi.spyOn(longMedia, 'fingerprintLocalMedia').mockResolvedValue('ab'.repeat(32));
    const attempt = () => {
      const event = new Event('app:before-version-reload', { cancelable: true });
      act(() => { window.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    try {
      selectAudio();
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
      expect(attempt()).toBe(false);
      expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBeNull();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Activar guardado local' })); });
      await waitFor(() => expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).not.toBeNull());
      expect(attempt()).toBe(false);
      const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); });
      try {
        expect(attempt()).toBe(true);
        expect(screen.getByRole('status', { name: 'Estado del respaldo local' }).textContent).toContain('Cambios sin respaldar:');
        expect(profileGroup()).toBeTruthy();
      } finally { write.mockRestore(); }

      const currentBackup = localStorage.getItem(STUDIO_RECOVERY_KEY)!;
      const newerBackup = JSON.stringify({ ...JSON.parse(currentBackup), playhead: 7 });
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', {
          key: 'unrelated-preference', storageArea: localStorage, newValue: 'changed',
        }));
      });
      expect(screen.getByRole('button', { name: 'Pausar guardado local' })).toBeTruthy();
      act(() => {
        localStorage.setItem(STUDIO_RECOVERY_KEY, newerBackup);
        window.dispatchEvent(new StorageEvent('storage', {
          key: STUDIO_RECOVERY_KEY, storageArea: localStorage, oldValue: currentBackup, newValue: newerBackup,
        }));
      });
      expect(screen.getByRole('status', { name: 'Estado del respaldo local' }).textContent).toContain('Guardado detenido:');
      expect(screen.queryByRole('button', { name: 'Pausar guardado local' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reanudar guardado local sin recuperar' })).toBeNull();
      expect(profileGroup()).toBeTruthy();
      act(() => { window.dispatchEvent(new Event('pagehide')); });
      expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe(newerBackup);
      cleanup();
      expect(attempt()).toBe(false);
    } finally { fingerprint.mockRestore(); localStorage.removeItem(STUDIO_RECOVERY_KEY); }
  });

  it('offers explicit master project and backup controls in immersive finalization', async () => {
    localStorage.removeItem(STUDIO_RECOVERY_KEY);
    const fingerprint = vi.spyOn(longMedia, 'fingerprintLocalMedia').mockResolvedValue('ab'.repeat(32));
    try {
      selectAudio();
      fireEvent.click(screen.getByRole('button',{name:/Añadir fragmento/i}));
      await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Activar guardado local'}));});
      fireEvent.click(screen.getByRole('button',{name:'Abrir escritorio de edición'}));
      chooseProfile('doctor');
      fireEvent.click(screen.getByRole('button',{name:'Finalizar y exportar'}));
      const backup=screen.getByRole('region',{name:'Conservar proyecto antes de asignar'});
      expect(within(backup).getByRole('button',{name:'Guardar proyecto maestro (JSON)'})).toBeTruthy();
      fireEvent.click(within(backup).getByRole('button',{name:'Actualizar respaldo local ahora'}));
      expect(within(backup).getByRole('status').textContent).toContain('Respaldo local actualizado');
      expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).not.toBeNull();
      expect(screen.queryByRole('link',{name:'Continuar a asignación'})).toBeNull();
    } finally {fingerprint.mockRestore(); localStorage.removeItem(STUDIO_RECOVERY_KEY);}
  });

  it('opts in to local recovery and restores confirmed cuts on the original recording', async () => {
    localStorage.removeItem(STUDIO_RECOVERY_KEY);
    const fingerprint = vi.spyOn(longMedia, 'fingerprintLocalMedia').mockResolvedValue('ab'.repeat(32));
    try {
      selectAudio();
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
      chooseProfile('doctor');
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar y avanzar' }));
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Excluir y avanzar' }));
      expect(screen.getByRole('button', { name: 'Papelera editorial (1)' })).toBeTruthy();
      expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBeNull();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Activar guardado local' }));
      });
      await waitFor(() => expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).not.toBeNull(), { timeout: 2000 });
      expect(JSON.parse(localStorage.getItem(STUDIO_RECOVERY_KEY)!).confirmed).toEqual([0]);
      expect(JSON.parse(localStorage.getItem(STUDIO_RECOVERY_KEY)!).excluded.segments).toHaveLength(1);
      cleanup();
      selectAudio();
      fingerprint.mockResolvedValue('cd'.repeat(32));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Recuperar respaldo local' })); });
      expect(screen.getByRole('status', { name: 'Estado del respaldo local' }).textContent).toContain('otra grabación');
      expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
      fingerprint.mockResolvedValue('ab'.repeat(32));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Recuperar respaldo local' })); });
      expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('1/1');
      expect(screen.getByRole('button', { name: 'Papelera editorial (1)' })).toBeTruthy();
      expect(metadata(profileGroup()).role).toBe('doctor');
      expect(metadata(profileGroup()).language).toBe('en');
      const newerBackup = JSON.stringify({ ...JSON.parse(localStorage.getItem(STUDIO_RECOVERY_KEY)!), playhead: 7 });
      vi.spyOn(window, 'confirm').mockImplementationOnce(() => {
        localStorage.setItem(STUDIO_RECOVERY_KEY, newerBackup);
        return true;
      }).mockReturnValue(true);
      fireEvent.click(screen.getByRole('button', { name: 'Eliminar respaldo local' }));
      expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe(newerBackup);
      expect(screen.getByRole('status', { name: 'Estado del respaldo local' }).textContent).toContain('No se eliminó el respaldo');
      expect(screen.getByText(/Intervenciones \(1\/25\)/)).toBeTruthy();
      // A new explicit confirmation can delete the now-current snapshot.
      fireEvent.click(screen.getByRole('button', { name: 'Eliminar respaldo local' }));
      expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBeNull();
      expect(screen.getByText(/Intervenciones \(1\/25\)/)).toBeTruthy();
    } finally {
      cleanup();
      localStorage.removeItem(STUDIO_RECOVERY_KEY);
    }
  });

  it('seeks with the waveform slider and marks a precise segment boundary', () => {
    const player = selectAudio();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const slider = screen.getByRole('slider', { name: /Posición del reproductor/i });
    fireEvent.change(slider, { target: { value: '45.5' } });
    expect(player.currentTime).toBe(45.5);

    fireEvent.click(screen.getByRole('button', { name: /Marcar inicio actual/i }));
    expect((screen.getByLabelText('Inicio (segundos)') as HTMLInputElement).value).toBe('45.5');
  });

  it('omits original interpreter cues by default and supports safe EN/ES title labels', async () => {
    selectAudio();
    const subtitle = new File(['mock'], 'medical.srt', { type: 'text/plain' });
    const data = [
      '1', '00:00:00,000 --> 00:00:02,000', 'Doctor: How are you?', '',
      '2', '00:00:02,000 --> 00:00:03,000', 'Interpreter: Original interpreter rendition', '',
      '3', '00:00:03,000 --> 00:00:04,000', 'Paciente: Me duele la cabeza.',
    ].join('\n');
    Object.defineProperty(subtitle, 'text', { value: async () => data, configurable: true });

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [subtitle] },
      });
    });

    expect(screen.getByText(/Intervenciones \(2\/25\)/i)).toBeTruthy();
    expect(screen.getByText(/1 del intérprete original omitidas/i)).toBeTruthy();
    expect(screen.queryByText(/Original interpreter rendition/i)).toBeNull();
    expect(screen.getByText('Doctor: How are you?')).toBeTruthy();
    expect(screen.getByText('Paciente: Me duele la cabeza.')).toBeTruthy();

    chooseProfile('doctor', 0);
    fireEvent.click(screen.getAllByRole('button', { name: /Aplicar perfil e idioma al título/i })[0]);
    expect((screen.getAllByLabelText('Título')[0] as HTMLInputElement).value)
      .toBe('Doctor · 1 (EN)');
  });

  it('filters exact numbered groups and does not propagate to hidden turns', async () => {
    selectAudio();
    const source = new File(['mock'], 'groups.srt', { type: 'text/plain' });
    Object.defineProperty(source, 'text', { value: async () => [
      '1','00:00:00,000 --> 00:00:02,000','Speaker 1: Hello','',
      '2','00:00:02,000 --> 00:00:04,000','Speaker 10: Hola','',
      '3','00:00:04,000 --> 00:00:06,000','Speaker 1: Goodbye',
    ].join('\n') });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), { target: { files: [source] } });
    });
    fireEvent.change(screen.getByLabelText('Etiqueta de voz'), { target: { value: 'speaker 1' } });
    expect(profileGroups()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    chooseProfile('doctor');
    expect(screen.getByRole('button', { name: 'Aplicar perfil a 1 turnos de la misma etiqueta' })).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), { target: { value: 'Hello' } });
    expect(screen.queryByRole('button', { name: /Aplicar perfil a .* turnos de la misma etiqueta/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Revisar este grupo de voz' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    expect(selector.options).toHaveLength(2);
    expect(screen.getByRole('searchbox', { name: 'Buscar intervenciones' })).toHaveProperty('value', 'grupo: speaker 1');
    expect(metadata(profileGroup()).role).toBe('doctor');
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('0/3');
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Ver todos los grupos' }));
    expect(selector.options).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: /Mostrar herramientas agrupadas/ }));
    fireEvent.change(screen.getByLabelText('Etiqueta de voz'), { target: { value: 'speaker 1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar perfil a 1 turnos de la misma etiqueta' }));
    fireEvent.click(screen.getByRole('button', { name: 'Volver a lista' }));
    fireEvent.change(screen.getByLabelText('Etiqueta de voz'), { target: { value: '' } });
    expect(roles()).toEqual(['doctor','unknown','doctor']);
  });

  it('applies the active profile only to the same numbered source speaker and supports undo', async () => {
    selectAudio();
    const subtitle = new File(['mock'], 'speakers.srt', { type: 'text/plain' });
    Object.defineProperty(subtitle, 'text', { value: async () => [
      '1', '00:00:00,000 --> 00:00:02,000', 'Speaker 1: Hello', '',
      '2', '00:00:02,000 --> 00:00:04,000', 'Speaker 2: Hola', '',
      '3', '00:00:04,000 --> 00:00:06,000', 'Speaker 1: How are you?',
    ].join('\n') });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [subtitle] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[0].value } });
    const navigation = screen.getByRole('navigation', {name:'Navegador de intervenciones'});
    const card = profileGroup().closest('article')!;
    const toggle = screen.getByRole('button', {name:/Mostrar herramientas agrupadas/});
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('region', {name:'Grupos de voz'})).toBeNull();
    expect(screen.queryByRole('region', {name:'Clasificación rápida de perfiles'})).toBeNull();
    expect(screen.getByRole('button',{name:'Confirmar y avanzar'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'Excluir y avanzar'})).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const groups = screen.getByRole('region', {name:'Grupos de voz'});
    expect(navigation.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(groups) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole('group',{name:/^Perfil de intervención /})).toHaveLength(1);
    fireEvent.click(toggle);
    expect(screen.queryByRole('region', {name:'Grupos de voz'})).toBeNull();
    expect(screen.getAllByRole('group',{name:/^Perfil de intervención /})).toHaveLength(1);
    chooseProfile('doctor');
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar perfil a 1 turnos de la misma etiqueta' }));
    fireEvent.change(selector, { target: { value: selector.options[2].value } });
    expect(metadata(profileGroup()).role).toBe('doctor');
    expect(metadata(profileGroup()).language).toBe('en');
    fireEvent.change(selector, { target: { value: selector.options[1].value } });
    expect(metadata(profileGroup()).role).toBe('unknown');
    fireEvent.click(screen.getByRole('button', { name: /Deshacer.*hablantes/i }));
    fireEvent.change(selector, { target: { value: selector.options[2].value } });
    expect(metadata(profileGroup()).role).toBe('unknown');
  });

  it('excludes all recognized interpreter turns at once and restores private references on undo', async () => {
    selectAudio();
    fireEvent.click(screen.getByLabelText(/Excluir intervenciones del intérprete original al importar/i));
    const subtitle = new File(['mock'], 'dialogue.srt', { type: 'text/plain' });
    Object.defineProperty(subtitle, 'text', { value: async () => [
      '1', '00:00:00,000 --> 00:00:02,000', 'Doctor: Hello', '',
      '2', '00:00:02,000 --> 00:00:03,000', 'Interpreter: Original rendition', '',
      '3', '00:00:03,000 --> 00:00:04,000', 'Paciente: Hola',
    ].join('\n'), configurable: true });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [subtitle] },
      });
    });

    expect(screen.getByText(/Intervenciones \(3\/25\)/)).toBeTruthy();
    expect(screen.getByText('Interpreter: Original rendition')).toBeTruthy();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Excluir 1 intervención del intérprete' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Quedarán 2 intervenciones activas.'));
    expect(screen.getByRole('region', { name: 'Intervenciones excluidas' })).toBeTruthy();
    expect(screen.getByText(/Intervenciones \(2\/25\)/)).toBeTruthy();
    expect(screen.queryByText('Interpreter: Original rendition')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer exclusión de intérpretes' }));
    expect(screen.getByText(/Intervenciones \(3\/25\)/)).toBeTruthy();
    expect(screen.getByText('Interpreter: Original rendition')).toBeTruthy();
  });

  it('applies the medical language pattern only to visible pending doctor and patient turns and supports undo', async () => {
    selectAudio(180);
    fireEvent.click(screen.getByLabelText(/Excluir intervenciones del intérprete original al importar/i));
    const subtitle = new File(['mock'], 'legacy.srt', { type: 'text/plain' });
    const labels = ['Doctor', 'Paciente', 'Doctor', 'Interpreter', 'Paciente'];
    Object.defineProperty(subtitle, 'text', { value: async () => labels.map((label, i) =>
      (i + 1) + '\n00:00:0' + i + ',000 --> 00:00:0' + (i + 1) + ',000\n' + label + ': Test').join('\n\n'), configurable: true });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), { target: { files: [subtitle] } });
    });
    expect(roles()).toEqual(['doctor', 'patient', 'doctor', 'interpreter', 'patient']);
    chooseProfile('doctor', 2);
    fireEvent.change(screen.getAllByLabelText('Título')[4], { target: { value: 'Oculto' } });
    const search = screen.getByRole('searchbox', { name: 'Buscar intervenciones' });
    fireEvent.change(search, { target: { value: 'Oculto' } });
    expect(screen.getByRole('button', { name: /Completar cliente EN \/ hispanohablante ES \(1 pendientes visibles\)/ })).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Completar cliente EN \/ hispanohablante ES \(3 pendientes visibles\)/ }));
    expect(languages()).toEqual(['en', 'es', 'en', 'unknown', 'es']);
    fireEvent.click(screen.getByRole('button', { name: /Deshacer asignación de idiomas/i }));
    expect(languages()).toEqual(['unknown', 'unknown', 'en', 'unknown', 'unknown']);
  });

  it('assigns a chosen speaker only to pending visible turns and supports undo', () => {
    selectAudio();
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    }
    expect(profileGroups()).toHaveLength(3);
    chooseProfile('patient', 0);
    fireEvent.click(screen.getByRole('button', { name: 'Cliente · EN (2)' }));
    expect(roles()).toEqual(['patient', 'doctor', 'doctor']);
    expect(languages()).toEqual(['es', 'en', 'en']);
    expect(screen.getByText(/Perfil Cliente \(EN\) asignado a 2 intervenciones/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer asignación de hablantes' }));
    expect(roles()).toEqual(['patient', 'unknown', 'unknown']);
    expect(languages()).toEqual(['es', 'unknown', 'unknown']);
  });

  it('applies bulk speaker review only to turns currently shown by the search filter', () => {
    selectAudio();
    for (let i = 0; i < 4; i++) {
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    }
    const titles = screen.getAllByLabelText('Título') as HTMLInputElement[];
    fireEvent.change(titles[0], { target: { value: 'Afuera de búsqueda' } });
    fireEvent.change(titles[1], { target: { value: 'Afuera de búsqueda 2' } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), {
      target: { value: 'Intervención' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cliente · EN (2)' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), {
      target: { value: '' },
    });
    expect(roles()).toEqual(['unknown', 'unknown', 'doctor', 'doctor']);
  });

  it('navigates active and excluded cuts from the optional timeline without replaying or restoring them', () => {
    const player = selectAudio();
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const starts = screen.getAllByLabelText('Inicio (segundos)').map(input => Number((input as HTMLInputElement).value));
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[1].value } });
    fireEvent.click(screen.getByRole('button', { name: 'Excluir y avanzar' }));
    const toolbar = within(screen.getByRole('group', { name: 'Herramientas de revisión' }));
    expect(toolbar.getByRole('button', { name: /^Centro de revisión/ })).toBeTruthy();
    expect(toolbar.getByRole('button', { name: 'Papelera editorial (1)' })).toBeTruthy();
    fireEvent.click(toolbar.getByRole('button', { name: 'Mostrar línea de tiempo' }));
    const timeline = screen.getByLabelText('Localizar corte en línea de tiempo') as HTMLSelectElement;
    const first = Array.from(timeline.options).find(option => option.textContent?.includes('Intervención 1'))!;
    const excluded = Array.from(timeline.options).find(option => option.value.startsWith('x:'))!;
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), { target: { value: 'Intervención 3' } });
    fireEvent.change(timeline, { target: { value: first.value } });
    expect(player.currentTime).toBe(starts[0]);
    expect(screen.getByRole('searchbox', { name: 'Buscar intervenciones' })).toHaveProperty('value', '');
    fireEvent.change(timeline, { target: { value: excluded.value } });
    expect(player.currentTime).toBe(starts[1]);
    expect(screen.getByRole('region', { name: 'Intervenciones excluidas' })).toBeTruthy();
    expect(screen.getByText(/Intervenciones \(2\/25\)/)).toBeTruthy();
    expect(player.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar línea de tiempo' }));
    expect(screen.queryByRole('region', { name: 'Línea de tiempo de intervenciones' })).toBeNull();
  });

  it('shows an overlap outside the current filter and navigates to it without editing or playing audio', () => {
    const player = selectAudio();
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const boundary = Number((screen.getAllByLabelText('Inicio (segundos)')[1] as HTMLInputElement).value);
    fireEvent.change(screen.getAllByLabelText('Final (segundos)')[0], { target: { value: String(boundary + 0.2) } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), { target: { value: 'Intervención 1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const conflicts = () => screen.getByRole('group', { name: 'Solapamientos de la intervención activa' });
    expect(conflicts().textContent).toContain('1 intervención en conflicto · #2');
    expect(conflicts().textContent).toContain('0.200 s superpuestos');
    fireEvent.click(within(conflicts()).getByRole('button', { name: 'Revisar conflicto #2' }));
    expect(screen.getByRole('searchbox', { name: 'Buscar intervenciones' })).toHaveProperty('value', '');
    expect(screen.getByText('Intervención 2 de 2 · 2 de 2 visibles')).toBeTruthy();
    expect(Number((screen.getByLabelText('Inicio (segundos)') as HTMLInputElement).value)).toBeCloseTo(boundary);
    expect(conflicts().textContent).toContain('1 intervención en conflicto · #1');
    expect(player.play).not.toHaveBeenCalled();
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('0/2');
    fireEvent.change(screen.getByLabelText('Inicio (segundos)'), { target: { value: String(boundary + 0.2) } });
    expect(screen.queryByRole('group', { name: 'Solapamientos de la intervención activa' })).toBeNull();
  });

  it('previews a proposed overlap correction without editing either cut, then applies and undoes it', () => {
    const player = selectAudio();
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const boundary = Number((screen.getAllByLabelText('Inicio (segundos)')[1] as HTMLInputElement).value);
    const originalEnd = boundary + 0.2;
    fireEvent.change(screen.getAllByLabelText('Final (segundos)')[0], { target: { value: String(originalEnd) } });
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[0].value } });
    expect(screen.getByRole('region', { name: 'Propuesta de ajuste de tiempos' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar propuesta' }));
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(Number((screen.getByLabelText('Final (segundos)') as HTMLInputElement).value)).toBeCloseTo(originalEnd);
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar ajuste de tiempos' }));
    expect(Number((screen.getByLabelText('Final (segundos)') as HTMLInputElement).value)).toBeCloseTo(boundary);
    expect(screen.queryByRole('region', { name: 'Propuesta de ajuste de tiempos' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer ajuste de tiempos' }));
    expect(Number((screen.getByLabelText('Final (segundos)') as HTMLInputElement).value)).toBeCloseTo(originalEnd);
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente intervención' }));
    expect(Number((screen.getByLabelText('Inicio (segundos)') as HTMLInputElement).value)).toBeCloseTo(boundary);
  });

  it('shows issues outside active filters and jumps directly to a technical issue without playing audio', () => {
    const player = selectAudio();
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const titles = screen.getAllByLabelText('Título');
    fireEvent.change(titles[2], { target: { value: '' } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), {
      target: { value: 'Intervención 1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Centro de revisión (3)' }));
    fireEvent.change(screen.getByLabelText('Tipo de incidencia'), { target: { value: 'title' } });
    expect(screen.queryByRole('button', { name: 'Revisar intervención 1' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Revisar intervención 3' }));
    expect(screen.queryByRole('region', { name: 'Centro de revisión editorial' })).toBeNull();
    expect(screen.getByText('Intervención 3 de 3 · 3 de 3 visibles')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ocultar ajustes avanzados' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('searchbox', { name: 'Buscar intervenciones' })).toHaveProperty('value', '');
    expect(screen.getByRole('button', { name: 'Confirmar y avanzar' })).toHaveProperty('disabled', true);
    expect(player.play).not.toHaveBeenCalled();
  });

  it('opens a correction hidden by an exact voice-group filter without changing any profile', async () => {
    const player = selectAudio();
    const source = new File(['mock'], 'groups.srt', { type: 'text/plain' });
    Object.defineProperty(source, 'text', { value: async () => [
      '1','00:00:00,000 --> 00:00:02,000','Speaker 1: Hello','',
      '2','00:00:02,000 --> 00:00:04,000','Speaker 10: Hola',
    ].join('\n') });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), { target: { files: [source] } });
    });
    fireEvent.change(screen.getByLabelText('Etiqueta de voz'), { target: { value: 'speaker 1' } });
    expect(profileGroups()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Centro de revisión (2)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Elegir perfil de intervención 2' }));
    expect(screen.queryByRole('region', {name:'Grupos de voz'})).toBeNull();
    expect(screen.getByLabelText('Etiqueta de voz')).toHaveProperty('value', '');
    expect(screen.getByRole('searchbox', { name: 'Buscar intervenciones' })).toHaveProperty('value', '');
    expect(screen.getByText('Intervención 2 de 2 · 2 de 2 visibles')).toBeTruthy();
    expect(document.activeElement).toBe(within(profileGroup()).getByRole('button', { name: 'Cliente · EN' }));
    expect(metadata(profileGroup()).role).toBe('unknown');
    expect(player.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a lista' }));
    expect(roles()).toEqual(['unknown', 'unknown']);
  });

  it('opens the precise correction field without changing cuts or playing audio', () => {
    const player = selectAudio();
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.change(screen.getAllByLabelText('Título')[1], { target: { value: '' } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), {
      target: { value: 'Intervención 1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Centro de revisión (2)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Editar título de intervención 2' }));
    expect(screen.getByLabelText('Título')).toBe(document.activeElement);
    expect(screen.getByLabelText('Título')).toHaveProperty('value', '');
    expect(screen.getByRole('searchbox', { name: 'Buscar intervenciones' })).toHaveProperty('value', '');
    expect(metadata(profileGroup()).role).toBe('unknown');
    fireEvent.click(screen.getByRole('button', { name: 'Centro de revisión (2)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Elegir perfil de intervención 1' }));
    expect(within(profileGroup()).getByRole('button', { name: 'Cliente · EN' })).toBe(document.activeElement);
    expect(metadata(profileGroup()).role).toBe('unknown');
    expect(screen.getByRole('button', { name: 'Ajustes avanzados' }).getAttribute('aria-expanded')).toBe('false');
    expect(player.play).not.toHaveBeenCalled();
  });

  it('shows global review progress independent of search filters and updates after edits', () => {
    selectAudio();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const summary = () => screen.getByRole('status', { name: 'Resumen de revisión de intervenciones' }).textContent || '';
    expect(summary()).toMatch(/Revisión de roles e idiomas:\s*0\/2 sin pendientes/);
    expect(summary()).toContain('2 sin hablante');
    expect(summary()).toContain('2 con idioma por revisar');

    chooseProfile('doctor', 0);
    expect(summary()).toMatch(/Revisión de roles e idiomas:\s*1\/2 sin pendientes/);
    expect(summary()).toContain('1 sin hablante');
    expect(summary()).toContain('1 con idioma por revisar');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), {
      target: { value: 'Intervención 2' },
    });
    expect(summary()).toMatch(/Revisión de roles e idiomas:\s*1\/2 sin pendientes/);
    expect(summary()).toContain('1 sin hablante');
  });

  it('identifies original interpreter turns as pending until excluded', () => {
    selectAudio();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    chooseProfile('interpreter');
    const summary = screen.getByRole('status', { name: 'Resumen de revisión de intervenciones' });
    expect(summary.textContent).toMatch(/Revisión de roles e idiomas:\s*0\/1 sin pendientes/);
    expect(summary.textContent).toContain('1 del intérprete original por excluir');
    expect(summary.textContent).toContain('0 con idioma por revisar');
  });

  it('navigates visible pending turns in chronological order without editing audio', () => {
    selectAudio();
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    }
    const next = screen.getByRole('button', { name: 'Ir al siguiente pendiente' });
    fireEvent.click(next);
    expect((document.activeElement as HTMLElement)?.id).toBe('studio-intervention-studio-1');
    fireEvent.click(next);
    expect((document.activeElement as HTMLElement)?.id).toBe('studio-intervention-studio-2');

    // A search filter constrains navigation. If the prior turn is hidden,
    // the first visible pending turn receives focus.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), {
      target: { value: 'Intervención 3' },
    });
    fireEvent.click(next);
    expect((document.activeElement as HTMLElement)?.id).toBe('studio-intervention-studio-3');
    expect(screen.getByText(/Intervenciones \(3\/25\)/)).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), {
      target: { value: '' },
    });
    expect(roles()).toEqual(['unknown', 'unknown', 'unknown']);
  });

  it('only plays the next visible unconfirmed turn after an opt-in and explicit confirmation', () => {
    const player = selectAudio();
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const titles = screen.getAllByLabelText('Título');
    fireEvent.change(titles[0], { target: { value: 'Visible A' } });
    fireEvent.change(titles[1], { target: { value: 'Oculto' } });
    fireEvent.change(titles[2], { target: { value: 'Visible C' } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), { target: { value: 'Visible' } });
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[0].value } });
    const optIn = screen.getByRole('checkbox', { name: 'Escuchar siguiente al confirmar' });
    expect(optIn).toHaveProperty('checked', false);
    fireEvent.click(optIn);
    expect(player.play).not.toHaveBeenCalled();
    chooseProfile('doctor');
    expect(player.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y avanzar' }));
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(player.currentTime).toBe(60);
    expect(screen.getByText('Intervención 3 de 3 · 2 de 2 visibles')).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('1/3');
    player.currentTime = 90;
    fireEvent.timeUpdate(player);
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('1/3');
    chooseProfile('patient');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y avanzar' }));
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('2/3');
  });

  it('does not start an invalid next range even when consecutive listening is enabled', () => {
    const player = selectAudio();
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.change(screen.getAllByLabelText('Final (segundos)')[1], { target: { value: '121' } });
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[0].value } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Escuchar siguiente al confirmar' }));
    chooseProfile('doctor');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y avanzar' }));
    expect(screen.getByText('Intervención 2 de 2 · 2 de 2 visibles')).toBeTruthy();
    expect(player.play).not.toHaveBeenCalled();
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('1/2');
  });

  it('confirms a classified turn and advances without losing it while filtering unconfirmed turns', () => {
    const player = selectAudio();
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[0].value } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sin confirmar (2)' }));
    const confirm = () => screen.getByRole('button', { name: 'Confirmar y avanzar' });
    expect(confirm()).toHaveProperty('disabled', true);
    chooseProfile('doctor');
    expect(confirm()).toHaveProperty('disabled', false);
    expect(screen.getByText('Intervención 1 de 2 · 1 de 2 visibles')).toBeTruthy();
    fireEvent.click(confirm());
    expect(screen.getByText('Intervención 2 de 2 · 1 de 1 visibles')).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('1/2');
    expect(player.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sin confirmar (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Anterior intervención' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ajustes avanzados' }));
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Título modificado' } });
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('0/2');
    fireEvent.keyDown(screen.getByLabelText('Título'), { key: 'Enter', ctrlKey: true });
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('0/2');
    fireEvent.keyDown(confirm(), { key: 'Enter', ctrlKey: true });
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('1/2');
    expect(screen.getByText('Intervención 2 de 2 · 2 de 2 visibles')).toBeTruthy();
  });

  it('prioritizes classification before private captions, with advanced controls collapsed per turn', async () => {
    const player = selectAudio();
    const subtitle = new File(['mock'], 'review.srt', { type: 'text/plain' });
    Object.defineProperty(subtitle, 'text', { value: async () => [
      '1', '00:00:00,000 --> 00:00:02,000', 'Doctor: Hello', '',
      '2', '00:00:02,000 --> 00:00:04,000', 'Paciente: Hola',
    ].join('\n') });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [subtitle] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[0].value } });
    const profile = profileGroup();
    expect(profile.closest('[hidden]')).toBeNull();
    expect(profile.compareDocumentPosition(screen.getByText('Doctor: Hello')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Marcar inicio actual' })).toBeTruthy();
    expect(screen.getByLabelText('Título').closest('[hidden]')).not.toBeNull();
    const marks = within(screen.getByRole('group', { name: 'Marcar límites de la intervención' }));
    player.currentTime = 0.25;
    fireEvent.click(marks.getByRole('button', { name: 'Marcar inicio actual' }));
    expect(Number((screen.getByLabelText('Inicio (segundos)') as HTMLInputElement).value)).toBeCloseTo(0.25);
    player.currentTime = 1.75;
    fireEvent.click(marks.getByRole('button', { name: 'Marcar fin actual' }));
    expect(Number((screen.getByLabelText('Final (segundos)') as HTMLInputElement).value)).toBeCloseTo(1.75);
    expect(screen.getByRole('button', { name: 'Ajustes avanzados' }).getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Ajustes avanzados' }));
    expect(screen.getByRole('button', { name: 'Marcar inicio actual' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Dividir intervención 1/ })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Marcar inicio actual' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Marcar fin actual' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente intervención' }));
    expect(screen.getByRole('button', { name: 'Ajustes avanzados' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: 'Marcar inicio actual' })).toBeTruthy();
    expect(player.play).not.toHaveBeenCalled();
  });

  it('recovers an excluded turn after further edits, and removes the trash entry on restoration', () => {
    selectAudio();
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[0].value } });
    fireEvent.click(screen.getByRole('button', { name: 'Excluir y avanzar' }));
    expect(screen.getByText(/Intervenciones \(2\/25\)/)).toBeTruthy();
    chooseProfile('doctor');
    expect(screen.queryByRole('button', { name: 'Deshacer eliminación de intervención' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Papelera editorial (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Recuperar Intervención 1' }));
    expect(screen.getByText(/Intervenciones \(3\/25\)/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Papelera editorial (1)' })).toBeNull();
    expect(metadata(profileGroup()).role).toBe('unknown');
  });

  it('excludes the active turn, advances chronologically and restores its private reference on undo', async () => {
    const player = selectAudio();
    const subtitle = new File(['mock'], 'exclude.srt', { type: 'text/plain' });
    Object.defineProperty(subtitle, 'text', { value: async () => [
      '1', '00:00:00,000 --> 00:00:02,000', 'Doctor: First', '',
      '2', '00:00:02,000 --> 00:00:04,000', 'Paciente: Second', '',
      '3', '00:00:04,000 --> 00:00:06,000', 'Doctor: Third',
    ].join('\n') });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [subtitle] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[1].value } });
    fireEvent.click(screen.getByRole('button', { name: 'Excluir y avanzar' }));
    expect(screen.getByText(/Intervenciones \(2\/25\)/)).toBeTruthy();
    expect(screen.getByText('Doctor: Third')).toBeTruthy();
    expect(screen.queryByText('Paciente: Second')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer eliminación de intervención' }));
    expect(screen.getByText(/Intervenciones \(3\/25\)/)).toBeTruthy();
    expect(screen.getByText('Paciente: Second')).toBeTruthy();
    expect(player.isConnected).toBe(true);
    expect(player.play).not.toHaveBeenCalled();
  });

  it('edits one intervention at a time in focus mode and preserves edits on navigation', () => {
    const player = selectAudio();
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[0].value } });
    expect(profileGroups()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Anterior intervención' })).toHaveProperty('disabled', true);
    chooseProfile('doctor');
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente intervención' }));
    expect(profileGroups()).toHaveLength(1);
    expect(metadata(profileGroup()).role).toBe('unknown');
    fireEvent.click(screen.getByRole('button', { name: 'Anterior intervención' }));
    expect(metadata(profileGroup()).role).toBe('doctor');
    expect(metadata(profileGroup()).language).toBe('en');
    expect(player.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a lista' }));
    expect(profileGroups()).toHaveLength(3);
  });

  it('isolates both media elements when a replacement recording is accepted', () => {
    const original = selectAudio();
    const originalPair = screen.getByLabelText('Reproductor de preescucha sin pausa');
    const upload = screen.getByLabelText(/Grabación original MP3/i);
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const replacement = new File(['ID4'], 'different.mp3', { type: 'audio/mpeg' });
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const createUrl = vi.mocked(URL.createObjectURL);
    createUrl.mockClear();
    fireEvent.change(upload, { target: { files: [replacement] } });
    expect(confirmation).toHaveBeenCalledOnce();
    expect(createUrl).not.toHaveBeenCalled();
    expect(original.isConnected).toBe(true);
    expect(originalPair.isConnected).toBe(true);
    expect(screen.getByText(/Intervenciones \(1\/25\)/)).toBeTruthy();

    confirmation.mockReturnValue(true);
    createUrl.mockReset();
    createUrl.mockReturnValue('blob:replacement-audio');
    fireEvent.change(screen.getByLabelText(/Grabación original MP3/i), { target: { files: [replacement] } });
    expect(confirmation).toHaveBeenCalledTimes(2);
    expect(createUrl).toHaveBeenCalledWith(replacement);
    expect(createUrl.mock.results[0]?.value).toBe('blob:replacement-audio');
    const current = document.querySelector<HTMLAudioElement>('audio[controls]')!;
    const currentPair = screen.getByLabelText('Reproductor de preescucha sin pausa');
    expect(current).not.toBe(original);
    expect(currentPair).not.toBe(originalPair);
    expect(original.isConnected).toBe(false);
    expect(originalPair.isConnected).toBe(false);
    expect(current.getAttribute('src')).toBe('blob:replacement-audio');
    expect(currentPair.getAttribute('src')).toBe('blob:replacement-audio');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-audio');

    Object.defineProperty(current, 'duration', { configurable: true, value: 90 });
    fireEvent.loadedMetadata(current);
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    expect(screen.getByText(/Intervenciones \(1\/25\)/)).toBeTruthy();
  });

  it('preserves the current recording and cuts when preparing a replacement URL fails', () => {
    const original = selectAudio();
    const originalPair = screen.getByLabelText('Reproductor de preescucha sin pausa');
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Corte que se conserva' } });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(URL.revokeObjectURL).mockClear();
    vi.mocked(URL.createObjectURL).mockImplementationOnce(() => { throw new Error('URL allocation failed'); });
    fireEvent.change(screen.getByLabelText(/Grabación original MP3/i), {
      target: { files: [new File(['ID4'], 'different.mp3', { type: 'audio/mpeg' })] },
    });
    expect(original.isConnected).toBe(true);
    expect(originalPair.isConnected).toBe(true);
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith('blob:local-audio');
    expect(screen.getAllByText(/No se pudo preparar la nueva grabación/).length).toBeGreaterThan(0);
    expect(screen.getByDisplayValue('Corte que se conserva')).toBeTruthy();
    expect(screen.getByText(/Intervenciones \(1\/25\)/)).toBeTruthy();
  });

  it('switches between immersive editing and finalization without remounting media or losing edits', () => {
    const player = selectAudio();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Abrir escritorio de edición' }));
    expect(screen.getByRole('heading', { name: 'Audio Studio' })).toBeTruthy();
    expect(player.closest('[hidden]')).not.toBeNull();
    expect(player.isConnected).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Salir del escritorio' }));
    chooseProfile('doctor');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y avanzar' }));
    const confirmedCounts = screen.getByText(/Confirmadas/).parentElement;
    expect(confirmedCounts?.textContent).toContain('1');
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar y exportar' }));
    expect(player.pause).toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Preparar paquete del roleplay' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Navegador de intervenciones' })).toBeNull();
    expect(screen.queryByRole('searchbox', { name: 'Buscar intervenciones' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Herramientas de revisión' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Añadir fragmento/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Volver a lista' })).toBeNull();
    expect(document.querySelector('[role="group"][aria-label^="Perfil de intervención "]')?.closest('[hidden]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Editar proyecto' }));
    expect(screen.queryByRole('heading', { name: 'Preparar paquete del roleplay' })).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Buscar intervenciones' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Añadir fragmento/i })).toBeTruthy();
    expect(metadata(profileGroup()).role).toBe('doctor');
    expect(metadata(profileGroup()).language).toBe('en');
    expect(screen.getByText(/Confirmadas/).parentElement?.textContent).toContain('1');
    expect(player.isConnected).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Salir del escritorio' }));
    expect(player.closest('[hidden]')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Audio Studio' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Abrir escritorio de edición' }));
    expect(player.play).not.toHaveBeenCalled();
  });

  it('offers direct finalization only after global editorial completion without preparing a package', () => {
    const player = selectAudio();
    fireEvent.click(screen.getByRole('button',{name:/Añadir fragmento/i}));
    fireEvent.click(screen.getByRole('button',{name:'Abrir escritorio de edición'}));
    const label = 'Revisión completa · Ir a finalizar';
    expect(screen.queryByRole('button',{name:label})).toBeNull();
    chooseProfile('doctor');
    expect(screen.queryByRole('button',{name:label})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Confirmar y avanzar'}));
    fireEvent.click(screen.getByRole('button',{name:label}));
    expect(document.activeElement?.id).toBe('studio-export');
    expect(screen.getByRole('button',{name:'Finalizar y exportar'}).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('region',{name:'Calidad antes de publicar'})).toBeTruthy();
    expect(screen.queryByRole('link',{name:'Continuar a asignación'})).toBeNull();
    expect(player.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Editar proyecto'}));
    expect(screen.getByRole('status',{name:'Confirmaciones editoriales'}).textContent).toContain('1/1');
  });

  it('shows global finalization quality and returns directly to the affected cut without playing', () => {
    const player = selectAudio();
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Abrir escritorio de edición' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[0].value } });
    chooseProfile('doctor');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y avanzar' }));
    chooseProfile('patient');
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar y exportar' }));
    const quality = screen.getByRole('region', { name: 'Calidad antes de publicar' });
    const counts = within(quality).getByRole('status', { name: 'Estado de calidad del proyecto' });
    expect(counts.textContent).toContain('1Con incidencias');
    expect(counts.textContent).toContain('1Por confirmar');
    expect(counts.textContent).toContain('1Confirmadas');
    fireEvent.click(within(quality).getByRole('button', { name: 'Corregir primera incidencia' }));
    expect(screen.getByRole('button', { name: 'Editar proyecto' }).getAttribute('aria-pressed')).toBe('true');
    expect(metadata(profileGroup()).role).toBe('unknown');
    expect(document.activeElement).toBe(within(profileGroup()).getByRole('button', { name: 'Cliente · EN' }));
    expect(profileGroup().closest('article')?.id).toBe('studio-intervention-studio-3');
    expect(player.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar y exportar' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Calidad antes de publicar' })).getByRole('button', { name: 'Ver todas las pendientes' }));
    const review = screen.getByRole('region', { name: 'Centro de revisión editorial' });
    expect(document.activeElement).toBe(review);
    expect(within(review).getByRole('button', { name: 'Revisar intervención 3' })).toBeTruthy();
    expect(player.isConnected).toBe(true);
  });

  it('returns from immersive finalization to the invalid intervention before exporting', () => {
    selectAudio();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Abrir escritorio de edición' }));
    chooseProfile('interpreter');
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar y exportar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Descargar plan local de cortes (JSON)' }));
    expect(screen.getByRole('navigation', { name: 'Navegador de intervenciones' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Editar proyecto' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByRole('alert').some(element => element.textContent?.includes('intérprete original'))).toBe(true);
    expect(document.activeElement?.id).toBe('studio-intervention-studio-1');
  });

  it('controls the existing media player from focus mode without moving to the source panel', () => {
    const player = selectAudio();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const cursor = screen.getByRole('slider', { name: 'Posición de grabación en modo enfoque' }) as HTMLInputElement;
    fireEvent.change(cursor, { target: { value: '20' } });
    expect(player.currentTime).toBe(20);
    fireEvent.click(screen.getByRole('button', { name: 'Retroceder audio 5 segundos' }));
    expect(player.currentTime).toBe(15);
    fireEvent.click(screen.getByRole('button', { name: 'Avanzar audio 5 segundos' }));
    expect(player.currentTime).toBe(20);
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar intervención activa' }));
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(cursor.value).toBe(String(player.currentTime));
    expect(screen.getByRole('button', { name: 'Detener fragmento activo' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Pausar audio' }));
    expect(player.pause).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Escuchar intervención activa' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Volver a lista' }));
    expect(screen.queryByRole('slider', { name: 'Posición de grabación en modo enfoque' })).toBeNull();
  });

  it('nudges a confirmed cut, cancels its audition and requires fresh editorial confirmation', () => {
    const player = selectAudio();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    chooseProfile('doctor');
    fireEvent.change(screen.getByLabelText('Inicio (segundos)'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Final (segundos)'), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y avanzar' }));
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('1/1');
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar inicio' }));
    vi.mocked(player.pause).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Inicio: avanzar 100 milisegundos' }));
    expect(screen.getByLabelText('Inicio (segundos)')).toHaveProperty('value', '5.1');
    expect(screen.getByLabelText('Final (segundos)')).toHaveProperty('value', '15');
    expect(player.pause).toHaveBeenCalled();
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('0/1');
    expect(screen.getByRole('button', { name: 'Escuchar inicio' })).toBeTruthy();
  });

  it('auditions the first and last two seconds without changing the cut or confirming it', () => {
    const player = selectAudio();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    chooseProfile('doctor');
    fireEvent.change(screen.getByLabelText('Inicio (segundos)'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Final (segundos)'), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar inicio' }));
    expect(player.currentTime).toBe(5);
    expect(screen.getByRole('button', { name: 'Detener inicio' }).getAttribute('aria-pressed')).toBe('true');
    player.currentTime = 7;
    fireEvent.timeUpdate(player);
    expect(screen.getByRole('button', { name: 'Escuchar inicio' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar final' }));
    expect(player.currentTime).toBe(13);
    expect(screen.getByRole('button', { name: 'Detener final' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Detener final' }));
    expect(screen.getByRole('button', { name: 'Escuchar final' })).toBeTruthy();
    expect(screen.getByLabelText('Inicio (segundos)')).toHaveProperty('value', '5');
    expect(screen.getByLabelText('Final (segundos)')).toHaveProperty('value', '15');
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar final' }));
    fireEvent.change(screen.getByLabelText('Final (segundos)'), { target: { value: '14' } });
    expect(screen.getByRole('button', { name: 'Escuchar final' })).toBeTruthy();
    expect(player.play).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('0/1');
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar final' }));
    expect(player.currentTime).toBe(12);
    fireEvent.click(screen.getByRole('button', { name: 'Volver a lista' }));
    expect(player.pause).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Detener final' })).toBeNull();
  });

  it('stops an outdated cut preview when its limits change and replays only on request', () => {
    const player = selectAudio();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    chooseProfile('doctor');
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar intervención activa' }));
    expect(screen.getByRole('button', { name: 'Detener fragmento activo' })).toBeTruthy();
    vi.mocked(player.pause).mockClear();
    fireEvent.change(screen.getByLabelText('Inicio (segundos)'), { target: { value: '1.025' } });
    expect(player.pause).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Escuchar intervención activa' }).getAttribute('aria-pressed')).toBe('false');
    expect(player.play).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar intervención activa' }));
    expect(player.currentTime).toBeCloseTo(1.025);
    expect(player.play).toHaveBeenCalledTimes(2);
    vi.mocked(player.pause).mockClear();
    fireEvent.change(screen.getByLabelText('Final (segundos)'), { target: { value: '2.975' } });
    expect(player.pause).toHaveBeenCalled();
    expect(player.play).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar intervención activa' }));
    player.currentTime = 3;
    fireEvent.timeUpdate(player);
    expect(screen.getByRole('button', { name: 'Escuchar intervención activa' })).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('0/1');
  });

  it.each(['next', 'select', 'pending', 'filter'] as const)('stops the old preview on %s navigation without confirming or starting another', method => {
    const player = selectAudio();
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[0].value } });
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar intervención activa' }));
    expect(screen.getByRole('button', { name: 'Detener fragmento activo' })).toBeTruthy();
    vi.mocked(player.pause).mockClear();
    if (method === 'next') fireEvent.click(screen.getByRole('button', { name: 'Siguiente intervención' }));
    if (method === 'select') fireEvent.change(selector, { target: { value: selector.options[1].value } });
    if (method === 'pending') fireEvent.click(screen.getByRole('button', { name: 'Ir al siguiente pendiente' }));
    if (method === 'filter') fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), { target: { value: 'Intervención 2' } });
    expect(player.pause).toHaveBeenCalled();
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Escuchar intervención activa' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('0/2');
    expect(screen.getByText(/Intervención 2 de 2 ·/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar intervención activa' }));
    expect(player.play).toHaveBeenCalledTimes(2);
    expect(player.currentTime).toBe(30);
  });

  it('highlights exactly one recommended step as the project progresses', () => {
    const recommended = (href: string) => {
      const nav = screen.getByRole('navigation', { name: 'Ruta de creación del roleplay' });
      const current = nav.querySelectorAll('a[aria-current="step"]');
      expect(current).toHaveLength(1);
      expect(current[0].getAttribute('href')).toBe(href);
      expect(current[0].textContent).toContain('Continuar aquí');
    };
    const view = render(<RoleplayStudioPage />);
    recommended('#studio-source');
    view.unmount();
    const player = selectAudio();
    recommended('#studio-subtitles');
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    recommended('#studio-turns');
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    chooseProfile('doctor');
    recommended('#studio-turns');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y avanzar' }));
    recommended('#studio-export');
    expect(player.play).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: 'Continuar a asignación' })).toBeNull();
  });

  it('offers nearby section links and focuses the card explicitly for keyboard review', () => {
    const player = selectAudio();
    const nav = screen.getByRole('navigation', { name: 'Accesos rápidos del editor' });
    expect(within(nav).getByRole('link', { name: 'Grabación' }).getAttribute('href')).toBe('#studio-source');
    expect(within(nav).getByRole('link', { name: 'Transcripción' }).getAttribute('href')).toBe('#studio-subtitles');
    expect(within(nav).queryByRole('link', { name: 'Ir a finalizar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    expect(within(nav).getByRole('link', { name: 'Ir a finalizar' }).getAttribute('href')).toBe('#studio-export');
    expect(within(screen.getByRole('navigation', { name: 'Volver a edición' })).getByRole('link', { name: 'Volver a intervenciones' }).getAttribute('href')).toBe('#studio-turns');
    expect(document.getElementById('studio-export')?.tabIndex).toBe(-1);
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    fireEvent.click(screen.getByRole('button', { name: 'Usar atajos de teclado' }));
    const article = profileGroup().closest('article')!;
    expect(document.activeElement).toBe(article);
    fireEvent.keyDown(article, { key: '1' });
    expect(metadata(profileGroup())).toEqual({ role: 'doctor', language: 'en' });
    expect(player.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir escritorio de edición' }));
    expect(screen.queryByRole('navigation', { name: 'Accesos rápidos del editor' })).toBeNull();
  });

  it('reviews with scoped keyboard shortcuts without typing, confirming or excluding accidentally', () => {
    const player = selectAudio();
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[0].value } });
    const article = () => profileGroup().closest('article')!;
    article().focus();
    expect(article().getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(article(), { key: ' ' });
    expect(player.play).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(article(), { key: ' ', repeat: true });
    expect(screen.getByRole('button', { name: 'Detener fragmento activo' })).toBeTruthy();
    fireEvent.keyDown(article(), { key: ' ' });
    expect(screen.getByRole('button', { name: 'Escuchar intervención activa' })).toBeTruthy();
    fireEvent.keyDown(article(), { key: '1' });
    expect(metadata(profileGroup())).toEqual({ role: 'doctor', language: 'en' });
    fireEvent.keyDown(article(), { key: '2' });
    expect(metadata(profileGroup())).toEqual({ role: 'patient', language: 'es' });
    fireEvent.keyDown(article(), { key: '3' });
    expect(metadata(profileGroup())).toEqual({ role: 'interpreter', language: 'es' });
    expect(screen.getByRole('button', { name: 'Confirmar y avanzar' })).toHaveProperty('disabled', true);
    expect(screen.getByText(/Intervenciones \(2\/25\)/)).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Buscar intervenciones' });
    search.focus();
    fireEvent.keyDown(search, { key: '1' });
    expect(metadata(profileGroup()).role).toBe('interpreter');
    const profileButton = within(profileGroup()).getByRole('button', { name: 'Cliente · EN' });
    profileButton.focus();
    fireEvent.keyDown(profileButton, { key: '2' });
    expect(metadata(profileGroup()).role).toBe('interpreter');
    article().focus();
    fireEvent.keyDown(article(), { key: '1', altKey: true });
    expect(metadata(profileGroup()).role).toBe('interpreter');
    fireEvent.keyDown(article(), { key: 'ArrowRight' });
    expect(screen.getByText('Intervención 2 de 2 · 2 de 2 visibles')).toBeTruthy();
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status', { name: 'Confirmaciones editoriales' }).textContent).toContain('0/2');
  });

  it('keeps focus navigation within filtered interventions and allows direct selection', () => {
    selectAudio();
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Modo enfoque' }));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: selector.options[2].value } });
    expect(screen.getByText('Intervención 3 de 3 · 3 de 3 visibles')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), {
      target: { value: 'Intervención 2' },
    });
    expect(screen.getByText('Intervención 2 de 3 · 1 de 1 visibles')).toBeTruthy();
    expect(profileGroups()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Siguiente intervención' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Anterior intervención' })).toHaveProperty('disabled', true);
  });

  it('navigates backwards through pending turns and returns forwards without media playback', () => {
    const player = selectAudio();
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    }
    const previous = screen.getByRole('button', { name: 'Ir al pendiente anterior' });
    const next = screen.getByRole('button', { name: 'Ir al siguiente pendiente' });
    fireEvent.click(previous);
    expect((document.activeElement as HTMLElement)?.id).toBe('studio-intervention-studio-3');
    fireEvent.click(previous);
    expect((document.activeElement as HTMLElement)?.id).toBe('studio-intervention-studio-2');
    fireEvent.click(next);
    expect((document.activeElement as HTMLElement)?.id).toBe('studio-intervention-studio-3');
    expect(player.play).not.toHaveBeenCalled();
  });

  it('navigates to the nearest pending neighbor of a confirmed focused turn', () => {
    const player = selectAudio(180);
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button',{name:/Añadir fragmento/i}));
    fireEvent.click(screen.getByRole('button',{name:'Modo enfoque'}));
    const selector = screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    const secondId = selector.options[1].value;
    const thirdId = selector.options[2].value;
    fireEvent.change(selector,{target:{value:secondId}});
    chooseProfile('doctor');
    fireEvent.click(screen.getByRole('button',{name:'Confirmar y avanzar'}));
    fireEvent.change(selector,{target:{value:secondId}});
    fireEvent.click(screen.getByRole('button',{name:'Ir al siguiente pendiente'}));
    expect(selector.value).toBe(thirdId);
    expect(document.activeElement?.id).toBe('studio-intervention-'+thirdId);
    expect(player.play).not.toHaveBeenCalled();
  });

  it('returns focus to the review heading when confirming the last filtered turn', () => {
    const player = selectAudio();
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button',{name:/Añadir fragmento/i}));
    fireEvent.click(screen.getByRole('searchbox',{name:'Buscar intervenciones'}));
    fireEvent.change(screen.getByRole('searchbox',{name:'Buscar intervenciones'}),{target:{value:'Intervención 1'}});
    fireEvent.click(screen.getByRole('button',{name:'Modo enfoque'}));
    // Keep the filtered title stable when classification updates a generated title.
    fireEvent.click(screen.getByRole('button',{name:'Ajustes avanzados'}));
    fireEvent.change(screen.getByLabelText('Título'),{target:{value:'Intervención 1 personalizada'}});
    chooseProfile('doctor');
    fireEvent.click(screen.getByRole('checkbox',{name:'Sin confirmar (2)'}));
    fireEvent.click(screen.getByRole('button',{name:'Confirmar y avanzar'}));
    expect(document.activeElement?.id).toBe('studio-turns-heading');
    expect(screen.getByText(/hay 1 pendientes fuera de los filtros/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Confirmar y avanzar'})).toBeNull();
    expect(player.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Continuar revisión del proyecto'}));
    expect(screen.getByRole('searchbox',{name:'Buscar intervenciones'})).toHaveProperty('value','');
    expect(screen.getByRole('checkbox',{name:'Sin confirmar (1)'})).toHaveProperty('checked',false);
    expect(profileGroup().closest('article')?.id).toBe('studio-intervention-studio-2');
    expect(metadata(profileGroup()).role).toBe('unknown');
    expect(screen.getByRole('status',{name:'Confirmaciones editoriales'}).textContent).toContain('1/2');
    expect(screen.queryByRole('button',{name:'Continuar revisión del proyecto'})).toBeNull();
    expect(player.play).not.toHaveBeenCalled();
  });

  it('respects filtered pending turns when navigating backwards', () => {
    selectAudio();
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    }
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), {
      target: { value: 'Intervención 3' },
    });
    expect(screen.queryByRole('button', { name: 'Ir al pendiente anterior' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ir al siguiente pendiente' }));
    expect((document.activeElement as HTMLElement)?.id).toBe('studio-intervention-studio-3');
  });

  it('hides next-pending navigation after the only turn is fully reviewed', () => {
    selectAudio();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    expect(screen.getByRole('button', { name: 'Ir al siguiente pendiente' })).toBeTruthy();
    chooseProfile('doctor');
    expect(screen.queryByRole('button', { name: 'Ir al siguiente pendiente' })).toBeNull();
  });


  it('completes an SRT review selection from filtered cues without changing existing clips', async () => {
    selectAudio();
    const source = new File(['srt'], 'many.srt', { type: 'text/plain' });
    const transcript = Array.from({ length: 28 }, (_, index) => {
      const start = String(index * 2).padStart(2, '0');
      const end = String(index * 2 + 1).padStart(2, '0');
      const label = index === 10 || index === 20 ? 'Special case' : 'Other turn';
      return `${index + 1}\n00:00:${start},000 --> 00:00:${end},000\nDoctor: ${label}`;
    }).join('\n\n');
    Object.defineProperty(source, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [source] },
      });
    });
    expect(screen.getByText(/28 turnos disponibles y 25 seleccionados/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar selección SRT' }));
    expect(screen.getByText(/28 turnos disponibles y 0 seleccionados/)).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar turnos en transcripción' }), {
      target: { value: 'Special case' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Completar con turnos compatibles de esta página' }));
    expect(screen.getByText(/28 turnos disponibles y 2 seleccionados/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Aplicar selección al editor \(2\)/i }));
    expect(screen.getByText(/Intervenciones \(2\/25\)/)).toBeTruthy();
    expect(screen.queryByText(/Seleccionar turnos de la transcripción/)).toBeNull();
  });

  it('fills only the displayed SRT page, not unseen turns on other pages', async () => {
    selectAudio();
    const source = new File(['srt'], 'paged.srt', { type: 'text/plain' });
    const timestamp = (seconds: number) =>
      `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
    const transcript = Array.from({ length: 80 }, (_, index) =>
      `${index + 1}\n${timestamp(index)} --> ${timestamp(index + 1)}\nDoctor: Case ${index}`).join('\n\n');
    Object.defineProperty(source, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [source] },
      });
    });
    // Scope expensive accessibility queries to the filter controls or the
    // specific cue row, rather than traversing 60 rows of unrelated buttons.
    const controls = within(document.getElementById('studio-guided-cue-filters')!);
    const review = within(document.getElementById('studio-transcript-review')!);
    const checkbox = (number: number) => within(document.getElementById('studio-srt-cue-' + (number - 1))!)
      .getByRole('checkbox', { name: 'Seleccionar turno ' + number }) as HTMLInputElement;
    fireEvent.click(controls.getByRole('button', { name: 'Limpiar selección SRT' }));
    fireEvent.click(controls.getByRole('button', { name: 'Siguiente página SRT' }));
    expect(review.getByText('Mostrando 61–80 de 80 turnos')).toBeTruthy();
    fireEvent.click(controls.getByRole('button', { name: 'Completar con turnos compatibles de esta página' }));
    expect(review.getByText(/80 turnos disponibles y 20 seleccionados/)).toBeTruthy();
    fireEvent.click(controls.getByRole('button', { name: 'Anterior página SRT' }));
    expect((checkbox(1) as HTMLInputElement).checked)
      .toBe(false);
    expect(controls.getByRole('button', { name: 'Deseleccionar esta página (0)' })).toHaveProperty('disabled', true);
    fireEvent.click(checkbox(1));
    fireEvent.click(controls.getByRole('button', { name: 'Siguiente página SRT' }));
    expect(review.getByText('20/20 seleccionados en esta página')).toBeTruthy();
    fireEvent.click(controls.getByRole('button', { name: 'Deseleccionar esta página (20)' }));
    expect(review.getByText(/80 turnos disponibles y 1 seleccionados/)).toBeTruthy();
    expect(review.getByText('0/20 seleccionados en esta página')).toBeTruthy();
    fireEvent.click(controls.getByRole('button', { name: 'Anterior página SRT' }));
    expect(checkbox(1)).toHaveProperty('checked', true);
    fireEvent.click(checkbox(2));
    fireEvent.change(controls.getByRole('searchbox', { name: 'Buscar turnos en transcripción' }), {
      target: { value: 'Case 0' },
    });
    expect(controls.getByRole('button', { name: 'Completar con turnos compatibles de esta página' })).toHaveProperty('disabled', true);
    fireEvent.click(controls.getByRole('button', { name: 'Deseleccionar esta página (1)' }));
    expect(review.getByText(/80 turnos disponibles y 1 seleccionados/)).toBeTruthy();
    fireEvent.change(controls.getByRole('searchbox', { name: 'Buscar turnos en transcripción' }), {
      target: { value: '' },
    });
    expect(checkbox(1)).toHaveProperty('checked', false);
    expect(checkbox(2)).toHaveProperty('checked', true);
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
  });

  it('allows selecting through the larger touch label and listening independently', async () => {
    const player = selectAudio();
    const source = new File(['srt'], 'touch-controls.srt', { type: 'text/plain' });
    const stamp = (seconds: number) =>
      `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
    const transcript = Array.from({ length: 26 }, (_, index) =>
      `${index + 1}\n${stamp(index * 2)} --> ${stamp(index * 2 + 1)}\nDoctor (EN): Turn ${index + 1}`).join('\n\n');
    Object.defineProperty(source, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [source] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar selección SRT' }));
    const checkbox = screen.getByRole('checkbox', { name: 'Seleccionar turno 2' });
    const label = checkbox.closest('label')!;
    expect(label.className).toContain('min-h-11');
    expect(label.className).toContain('min-w-11');
    fireEvent.click(label);
    expect(checkbox).toHaveProperty('checked', true);
    expect(player.play).not.toHaveBeenCalled();
    const listen = screen.getByRole('button', { name: 'Escuchar solo turno 2' });
    expect(listen.className).toContain('min-h-11');
    fireEvent.click(listen);
    expect(player.play).toHaveBeenCalledOnce();
    expect(player.currentTime).toBe(2);
    expect(screen.getByRole('button', { name: 'Detener escucha de turno 2' }).getAttribute('aria-pressed')).toBe('true');
    expect(checkbox).toHaveProperty('checked', true);
    expect(screen.getByText(/26 turnos disponibles y 1 seleccionados/)).toBeTruthy();
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Detener escucha de turno 2' }));
    expect(screen.getByRole('button', { name: 'Escuchar solo turno 2' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(label);
    expect(checkbox).toHaveProperty('checked', false);
    expect(player.play).toHaveBeenCalledOnce();
  });

  it('keeps a hidden transcript audition stoppable without changing the selection', async () => {
    const player = selectAudio();
    const source = new File(['srt'], 'hidden-preview.srt', { type: 'text/plain' });
    const stamp = (seconds: number) =>
      `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
    const transcript = Array.from({ length: 80 }, (_, index) =>
      `${index + 1}\n${stamp(index)} --> ${stamp(index + 1)}\nDoctor (EN): Turn ${index + 1}`).join('\n\n');
    Object.defineProperty(source, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [source] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar selección SRT' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 2' }));
    const active = screen.getByRole('group', { name: 'Escucha activa de transcripción' });
    expect(within(active).getByRole('status').textContent).toContain('Escuchando turno 2');
    expect(player.currentTime).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente página SRT' }));
    expect(screen.queryByRole('button', { name: 'Detener escucha de turno 2' })).toBeNull();
    expect(within(active).getByRole('status').textContent).toContain('Fuera de la página o filtro actual');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar turnos en transcripción' }), {
      target: { value: 'not present' },
    });
    expect(within(active).getByRole('button', { name: 'Detener escucha activa' })).toBeTruthy();
    const pausesBefore = vi.mocked(player.pause).mock.calls.length;
    fireEvent.click(within(active).getByRole('button', { name: 'Detener escucha activa' }));
    expect(vi.mocked(player.pause).mock.calls.length).toBe(pausesBefore + 1);
    expect(screen.queryByRole('group', { name: 'Escucha activa de transcripción' })).toBeNull();
    expect(player.play).toHaveBeenCalledOnce();
    expect(screen.getByText(/80 turnos disponibles y 1 seleccionados/)).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar turnos en transcripción' }), {
      target: { value: '' },
    });
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' })).toHaveProperty('checked', true);
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
  });

  it('stops an old transcript audition when a replacement transcript is accepted', async () => {
    const player = selectAudio();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const source = (name: string, offset: number) => {
      const file = new File(['srt'], name, { type: 'text/plain' });
      const stamp = (seconds: number) =>
        `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
      const transcript = Array.from({ length: 26 }, (_, index) =>
        `${index + 1}\n${stamp(index + offset)} --> ${stamp(index + offset + 1)}\nDoctor (EN): Turn ${index + 1}`).join('\n\n');
      Object.defineProperty(file, 'text', { value: async () => transcript });
      return file;
    };
    const importFile = async (file: File) => {
      await act(async () => {
        fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
          target: { files: [file] },
        });
      });
    };
    await importFile(source('first.srt', 0));
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 2' }));
    expect(screen.getByRole('group', { name: 'Escucha activa de transcripción' })).toBeTruthy();
    const pausesBefore = vi.mocked(player.pause).mock.calls.length;
    confirm.mockReturnValue(false);
    await importFile(source('declined.srt', 10));
    expect(screen.getByRole('group', { name: 'Escucha activa de transcripción' })).toBeTruthy();
    expect(vi.mocked(player.pause).mock.calls.length).toBe(pausesBefore);
    confirm.mockReturnValue(true);
    await importFile(source('accepted.srt', 10));
    expect(screen.queryByRole('group', { name: 'Escucha activa de transcripción' })).toBeNull();
    expect(vi.mocked(player.pause).mock.calls.length).toBe(pausesBefore + 1);
    expect(player.play).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 2' }));
    expect(player.currentTime).toBe(11);
    expect(player.play).toHaveBeenCalledTimes(2);
  });

  it('filters by editorial profile and explicit language without changing selected turns', async () => {
    const player = selectAudio();
    const file = new File(['srt'], 'profile-search.srt', { type: 'text/plain' });
    const stamp = (seconds: number) =>
      `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
    const labels = ['Doctor (ES)', 'Patient (EN)', 'Doctor', 'Speaker 1 (ES)'];
    const transcript = Array.from({ length: 26 }, (_, index) =>
      `${index + 1}\n${stamp(index * 2)} --> ${stamp(index * 2 + 1)}\n${labels[index % 4]}: Reference ${index + 1}`).join('\n\n');
    Object.defineProperty(file, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [file] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar selección SRT' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' }));
    const search = screen.getByRole('searchbox', { name: 'Buscar turnos en transcripción' });
    fireEvent.change(search, { target: { value: 'perfil: cliente' } });
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })).toHaveProperty('checked', true);
    expect(screen.queryByRole('checkbox', { name: 'Seleccionar turno 2' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 3' })).toBeTruthy();
    fireEvent.change(search, { target: { value: 'idioma: es' } });
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })).toHaveProperty('checked', true);
    expect(screen.queryByRole('checkbox', { name: 'Seleccionar turno 2' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Seleccionar turno 3' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 4' })).toBeTruthy();
    fireEvent.change(search, { target: { value: 'idioma: pendiente' } });
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 3' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Seleccionar turno 1' })).toBeNull();
    const filters = within(screen.getByRole('group', { name: 'Filtros rápidos de transcripción' }));
    const english = filters.getByRole('button', { name: 'Inglés (EN)' });
    fireEvent.click(english);
    expect(english.getAttribute('aria-pressed')).toBe('true');
    expect(search).toHaveProperty('value', 'idioma: en');
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' })).toHaveProperty('checked', true);
    expect(screen.queryByRole('checkbox', { name: 'Seleccionar turno 1' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Solo seleccionados' }));
    fireEvent.click(filters.getByRole('button', { name: 'Idioma pendiente' }));
    expect(screen.queryByRole('checkbox', { name: 'Seleccionar turno 3' })).toBeNull();
    expect(screen.getByText(/Ningún turno coincide con los filtros/)).toBeTruthy();
    const reset = filters.getByRole('button', { name: 'Restablecer filtros SRT' });
    fireEvent.click(reset);
    expect(search).toHaveProperty('value', '');
    expect(screen.getByRole('checkbox', { name: 'Solo seleccionados' })).toHaveProperty('checked', false);
    expect(english.getAttribute('aria-pressed')).toBe('false');
    expect(reset).toHaveProperty('disabled', true);
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })).toHaveProperty('checked', true);
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' })).toHaveProperty('checked', true);
    expect(screen.getByText(/26 turnos disponibles y 2 seleccionados/)).toBeTruthy();
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
    expect(player.play).not.toHaveBeenCalled();
  });

  it('includes explicit language mismatches in the selected transcript alerts without altering cuts', async () => {
    const player = selectAudio();
    const source = new File(['srt'], 'languages.srt', { type: 'text/plain' });
    const stamp = (seconds: number) =>
      `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
    const transcript = Array.from({ length: 26 }, (_, index) =>
      `${index + 1}\n${stamp(index * 2)} --> ${stamp(index * 2 + 1)}\n${index === 0 ? 'Doctor (ES)' : 'Doctor (EN)'}: Turn ${index + 1}`).join('\n\n');
    Object.defineProperty(source, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [source] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar selección SRT' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' }));
    const summary = screen.getByRole('status', { name: 'Resumen de calidad de selección SRT' });
    expect(summary.textContent).toContain('1 con idioma incompatible con el perfil');
    fireEvent.click(screen.getByRole('button', { name: 'Revisar 1 turno con alerta' }));
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })).toHaveProperty('checked', true);
    expect(screen.queryByRole('checkbox', { name: 'Seleccionar turno 2' })).toBeNull();
    expect(screen.getByText(/26 turnos disponibles y 2 seleccionados/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Aplicar selección al editor (2)' })).toHaveProperty('disabled', false);
    expect(player.play).not.toHaveBeenCalled();
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a turnos seleccionados' }));
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' })).toHaveProperty('checked', true);
  });

  it('navigates selected transcript alerts in order without playing audio or changing cuts', async () => {
    const player = selectAudio();
    const file = new File(['srt'], 'alert-navigation.srt', { type: 'text/plain' });
    const stamp = (seconds: number) =>
      `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
    const labels = ['Doctor', 'Patient (ES)', 'Doctor (ES)', 'Speaker 1 (EN)'];
    const transcript = Array.from({ length: 26 }, (_, index) =>
      `${index + 1}\n${stamp(index * 2)} --> ${stamp(index * 2 + 1)}\n${labels[index % 4]}: Turn ${index + 1}`).join('\n\n');
    Object.defineProperty(file, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [file] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar selección SRT' }));
    for (const number of [1, 2, 3, 4]) {
      fireEvent.click(screen.getByRole('checkbox', { name: `Seleccionar turno ${number}` }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Revisar 3 turnos con alertas' }));
    const navigation = within(screen.getByRole('group', { name: 'Navegación de alertas de transcripción' }));
    expect(navigation.getByRole('button', { name: 'Alerta anterior' })).toHaveProperty('disabled', true);
    fireEvent.click(navigation.getByRole('button', { name: 'Ir a primera alerta' }));
    expect(document.activeElement?.id).toBe('studio-srt-cue-0');
    expect(navigation.getByRole('status').textContent).toContain('Alerta 1 de 3 · Turno 1');
    fireEvent.click(navigation.getByRole('button', { name: 'Siguiente alerta' }));
    expect(document.activeElement?.id).toBe('studio-srt-cue-2');
    fireEvent.click(navigation.getByRole('button', { name: 'Siguiente alerta' }));
    expect(document.activeElement?.id).toBe('studio-srt-cue-3');
    expect(navigation.getByRole('button', { name: 'Siguiente alerta' })).toHaveProperty('disabled', true);
    fireEvent.click(navigation.getByRole('button', { name: 'Alerta anterior' }));
    expect(document.activeElement?.id).toBe('studio-srt-cue-2');
    const search = screen.getByRole('searchbox', { name: 'Buscar turnos en transcripción' });
    fireEvent.change(search, { target: { value: 'idioma: pendiente' } });
    expect(navigation.getByRole('status').textContent).toContain('1 turno con alerta en la vista actual');
    expect(navigation.getByRole('button', { name: 'Ir a primera alerta' })).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    expect(navigation.getByRole('button', { name: 'Ir a primera alerta' })).toBeTruthy();
    expect(navigation.getByRole('button', { name: 'Alerta anterior' })).toHaveProperty('disabled', true);
    expect(player.play).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Aplicar selección al editor (4)' })).toHaveProperty('disabled', false);
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();

    // A manually deselected focused alert must not silently reactivate when
    // a later expansion includes the same source cue again.
    fireEvent.click(navigation.getByRole('button', { name: 'Ir a primera alerta' }));
    expect(document.activeElement?.id).toBe('studio-srt-cue-0');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' }));
    expect(navigation.getByRole('status').textContent).toContain('2 turnos con alertas en la vista actual');
    fireEvent.click(screen.getByRole('button', { name: 'Completar selección editorial (hasta 500)' }));
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })).toHaveProperty('checked', true);
    expect(navigation.getByRole('button', { name: 'Ir a primera alerta' })).toBeTruthy();
    expect(navigation.getByRole('button', { name: 'Retirar de la selección y continuar' })).toHaveProperty('disabled', true);
    expect(player.play).not.toHaveBeenCalled();
    expect(screen.getByText(/Intervenciones \(0\/500\)/)).toBeTruthy();
    fireEvent.click(navigation.getByRole('button', { name: 'Ir a primera alerta' }));
    expect(document.activeElement?.id).toBe('studio-srt-cue-0');
    fireEvent.click(screen.getByRole('button', { name: 'Restablecer filtros SRT' }));
    expect(screen.queryByRole('group', { name: 'Navegación de alertas de transcripción' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' })).toHaveProperty('checked', true);
  });

  it('navigates alerts across pages in an expanded project without editing the selection', async () => {
    const player = selectAudio();
    const file = new File(['srt'], 'paged-alerts.srt', { type: 'text/plain' });
    const stamp = (seconds: number) =>
      `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
    const transcript = Array.from({ length: 62 }, (_, index) =>
      `${index + 1}\n${stamp(index)} --> ${stamp(index + 1)}\nDoctor: Turn ${index + 1}`).join('\n\n');
    Object.defineProperty(file, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [file] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Completar selección editorial (hasta 500)' }));
    expect(screen.getByText(/62 turnos disponibles y 62 seleccionados/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Revisar 62 turnos con alertas' }));
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente página SRT' }));
    const navigation = within(screen.getByRole('group', { name: 'Navegación de alertas de transcripción' }));
    fireEvent.click(navigation.getByRole('button', { name: 'Ir a primera alerta de esta página' }));
    expect(document.activeElement?.id).toBe('studio-srt-cue-60');
    expect(navigation.getByRole('status').textContent).toContain('Alerta 61 de 62 · Turno 61');
    fireEvent.click(navigation.getByRole('button', { name: 'Alerta anterior' }));
    expect(document.activeElement?.id).toBe('studio-srt-cue-59');
    expect(screen.getByRole('spinbutton', { name: 'Página de intervenciones SRT' })).toHaveProperty('value', '1');
    fireEvent.click(navigation.getByRole('button', { name: 'Siguiente alerta' }));
    expect(document.activeElement?.id).toBe('studio-srt-cue-60');
    expect(screen.getByRole('spinbutton', { name: 'Página de intervenciones SRT' })).toHaveProperty('value', '2');
    expect(screen.getByRole('button', { name: 'Aplicar selección al editor (62)' })).toHaveProperty('disabled', false);
    expect(screen.getByText(/Intervenciones \(0\/500\)/)).toBeTruthy();
    expect(player.play).not.toHaveBeenCalled();

    // Shrinking the visible alerts to one page must also clamp the stored page.
    fireEvent.click(screen.getByRole('button', { name: 'Deseleccionar esta página (2)' }));
    expect(screen.getByRole('spinbutton', { name: 'Página de intervenciones SRT' })).toHaveProperty('value', '1');
    expect(screen.getByText(/62 turnos disponibles y 60 seleccionados/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Completar selección editorial (hasta 500)' }));
    expect(screen.getByText(/62 turnos disponibles y 62 seleccionados/)).toBeTruthy();
    expect(screen.getByRole('spinbutton', { name: 'Página de intervenciones SRT' })).toHaveProperty('value', '1');
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })).toHaveProperty('checked', true);
    expect(screen.getByText(/Intervenciones \(0\/500\)/)).toBeTruthy();
    expect(player.play).not.toHaveBeenCalled();
  });

  it('removes only the focused selected alert and continues to the next remaining alert', async () => {
    const player = selectAudio();
    const file = new File(['srt'], 'remove-alert.srt', { type: 'text/plain' });
    const stamp = (seconds: number) =>
      `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
    const labels = ['Doctor', 'Patient (ES)', 'Doctor (ES)', 'Speaker 1 (EN)'];
    const transcript = Array.from({ length: 26 }, (_, index) =>
      `${index + 1}\n${stamp(index * 2)} --> ${stamp(index * 2 + 1)}\n${labels[index % 4]}: Turn ${index + 1}`).join('\n\n');
    Object.defineProperty(file, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [file] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar selección SRT' }));
    for (const number of [1, 2, 3, 4]) {
      fireEvent.click(screen.getByRole('checkbox', { name: `Seleccionar turno ${number}` }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Revisar 3 turnos con alertas' }));
    const navigation = within(screen.getByRole('group', { name: 'Navegación de alertas de transcripción' }));
    const remove = navigation.getByRole('button', { name: 'Retirar de la selección y continuar' });
    expect(remove).toHaveProperty('disabled', true);
    fireEvent.click(navigation.getByRole('button', { name: 'Ir a primera alerta' }));
    fireEvent.click(remove);
    expect(document.activeElement?.id).toBe('studio-srt-cue-2');
    expect(navigation.getByRole('status').textContent).toContain('Alerta 1 de 2 · Turno 3');
    fireEvent.click(navigation.getByRole('button', { name: 'Siguiente alerta' }));
    fireEvent.click(remove);
    expect(document.activeElement?.id).toBe('studio-srt-cue-2');
    expect(navigation.getByRole('status').textContent).toContain('Alerta 1 de 1 · Turno 3');
    fireEvent.click(remove);
    expect(screen.queryByRole('group', { name: 'Navegación de alertas de transcripción' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Restablecer filtros SRT' }));
    expect(screen.getByRole('button', { name: 'Aplicar selección al editor (1)' })).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByRole('button', { name: 'Restablecer filtros SRT' }));
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })).toHaveProperty('checked', false);
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' })).toHaveProperty('checked', true);
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 3' })).toHaveProperty('checked', false);
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 4' })).toHaveProperty('checked', false);
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
    expect(player.play).not.toHaveBeenCalled();
  });

  it('includes known profiles without a language label in selected editorial alerts', async () => {
    const player = selectAudio();
    const source = new File(['srt'], 'pending-language.srt', { type: 'text/plain' });
    const stamp = (seconds: number) =>
      `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
    const labels = ['Doctor', 'Patient (ES)', 'Speaker 1 (EN)', 'Doctor (ES)'];
    const transcript = Array.from({ length: 26 }, (_, index) =>
      `${index + 1}\n${stamp(index * 2)} --> ${stamp(index * 2 + 1)}\n${labels[index % 4]}: Turn ${index + 1}`).join('\n\n');
    Object.defineProperty(source, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [source] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar selección SRT' }));
    for (const number of [1, 2, 3, 4]) {
      fireEvent.click(screen.getByRole('checkbox', { name: `Seleccionar turno ${number}` }));
    }
    const summary = screen.getByRole('status', { name: 'Resumen de calidad de selección SRT' });
    expect(summary.textContent).toContain('1 con idioma pendiente');
    expect(summary.textContent).toContain('1 sin hablante identificado');
    expect(summary.textContent).toContain('1 con idioma incompatible con el perfil');
    fireEvent.click(screen.getByRole('button', { name: 'Revisar 3 turnos con alertas' }));
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })).toHaveProperty('checked', true);
    expect(screen.queryByRole('checkbox', { name: 'Seleccionar turno 2' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 3' })).toHaveProperty('checked', true);
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 4' })).toHaveProperty('checked', true);
    expect(screen.getByRole('button', { name: 'Aplicar selección al editor (4)' })).toHaveProperty('disabled', false);
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
    expect(player.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a turnos seleccionados' }));
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' })).toHaveProperty('checked', true);
  });

  it('shows invalid overlapping SRT selections before apply and enables apply after correction', async () => {
    selectAudio();
    const source = new File(['srt'], 'overlapping.srt', { type: 'text/plain' });
    const stamp = (seconds: number) =>
      `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
    const transcript = Array.from({ length: 26 }, (_, index) => {
      const start = index === 0 ? 0 : index === 1 ? 2 : 4 + (index - 2) * 2;
      const end = index === 0 ? 3 : index === 1 ? 4 : start + 1;
      return `${index + 1}\n${stamp(start)} --> ${stamp(end)}\nDoctor (EN): Turn ${index + 1}`;
    }).join('\n\n');
    Object.defineProperty(source, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [source] },
      });
    });

    const toolbar = within(screen.getByRole('group', { name: 'Estado y aplicación de la selección SRT' }));
    const status = toolbar.getByRole('status', { name: 'Estado de selección SRT' });
    const apply = toolbar.getByRole('button', { name: /Aplicar selección al editor/i }) as HTMLButtonElement;
    expect(screen.getAllByRole('button', { name: /Aplicar selección al editor/i })).toHaveLength(1);
    expect(toolbar.getByRole('status', { name: 'Resumen de calidad de selección SRT' })).toBeTruthy();
    expect(apply.compareDocumentPosition(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(status.textContent).toContain('Audio seleccionado:');
    expect(apply.disabled).toBe(false);
    // The representative proposal changes which cues start selected.
    // Explicitly construct two conflicting manual turns to verify that the
    // same publish-time overlap validation still blocks applying them.
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar selección SRT' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' }));
    expect(status.textContent).toMatch(/Selección no válida:.*solapadas/);
    expect(apply.disabled).toBe(true);
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' }));
    expect(status.textContent).toContain('Audio seleccionado:');
    expect(apply.disabled).toBe(false);

    // Restoring the conflict creates two overlap-only alerts. Removing one
    // resolves both, so navigation must not focus the remaining clean turn.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revisar 2 turnos con alertas' }));
    const navigation = within(screen.getByRole('group', { name: 'Navegación de alertas de transcripción' }));
    fireEvent.click(navigation.getByRole('button', { name: 'Ir a primera alerta' }));
    fireEvent.click(navigation.getByRole('button', { name: 'Retirar de la selección y continuar' }));
    expect(screen.queryByRole('group', { name: 'Navegación de alertas de transcripción' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Restablecer filtros SRT' }));
    expect(apply.disabled).toBe(false);
    expect(apply.textContent).toContain('(1)');
    fireEvent.click(screen.getByRole('button', { name: 'Restablecer filtros SRT' }));
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })).toHaveProperty('checked', false);
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' })).toHaveProperty('checked', true);
  });

  it('expands a transcript beyond 25 turns without allowing an oversized package', async () => {
    selectAudio();
    const file = new File(['srt'], 'expanded.srt', { type: 'text/plain' });
    const content = Array.from({ length: 30 }, (_, index) => {
      const start = String(index * 2).padStart(2, '0');
      const end = String(index * 2 + 1).padStart(2, '0');
      return `${index + 1}\n00:00:${start},000 --> 00:00:${end},000\nDoctor: Turn ${index}`;
    }).join('\n\n');
    Object.defineProperty(file, 'text', { value: async () => content });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [file] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Completar selección editorial (hasta 500)' }));
    expect(screen.getByText(/30 turnos disponibles y 30 seleccionados/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar selección al editor (30)' }));
    expect(screen.getByText(/Intervenciones \(30\/500\)/)).toBeTruthy();
    expect(profileGroups()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Descargar plan local de cortes (JSON)' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Guardar borrador ampliado' })).toBeTruthy();

    const partSelector = screen.getByLabelText('Parte del roleplay') as HTMLSelectElement;
    const exportPart = screen.getByRole('button', { name: 'Descargar parte seleccionada (JSON local)' });
    expect(exportPart).toHaveProperty('disabled', true);
    expect(partSelector.options).toHaveLength(3);
    const fingerprint = vi.spyOn(longMedia, 'fingerprintLocalMedia').mockResolvedValue('ab'.repeat(32));
    const createDraft = vi.spyOn(longMedia, 'createLongMediaDraft');
    const downloaded: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloaded.push(this.download);
    });
    fireEvent.change(partSelector, { target: { value: partSelector.options[2].value } });
    expect(exportPart).toHaveProperty('disabled', false);
    await act(async () => { fireEvent.click(exportPart); });
    expect(fingerprint).toHaveBeenCalledTimes(1);
    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(createDraft.mock.calls[0][2].map(turn => turn.start)).toEqual([50, 52, 54, 56, 58]);
    expect(createDraft.mock.results[0].value.version).toBe(1);
    expect(downloaded).toEqual(['roleplay-studio-parte-2.json']);
    expect(screen.getByText(/Intervenciones \(30\/500\)/)).toBeTruthy();
    expect(screen.getByText(/Parte 2 descargada/)).toBeTruthy();
  });

  it('keeps a pending 26-turn SRT review when another transcript import is declined', async () => {
    selectAudio();
    const first = new File(['srt'], 'first.srt', { type: 'text/plain' });
    const content = Array.from({ length: 26 }, (_, index) => {
      const start = String(index * 2).padStart(2, '0');
      const end = String(index * 2 + 1).padStart(2, '0');
      return `${index + 1}\n00:00:${start},000 --> 00:00:${end},000\nDoctor: Old turn ${index}`;
    }).join('\n\n');
    Object.defineProperty(first, 'text', { value: async () => content });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [first] },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar selección SRT' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar turno 2' }));
    expect(screen.getByText(/26 turnos disponibles y 1 seleccionados/)).toBeTruthy();

    const replacement = new File(['srt'], 'replacement.srt', { type: 'text/plain' });
    Object.defineProperty(replacement, 'text', {
      value: async () => '1\n00:00:00,000 --> 00:00:05,000\nDoctor: New turn',
    });
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [replacement] },
      });
    });
    expect(confirmation).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/26 turnos disponibles y 1 seleccionados/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Seleccionar turno 2' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/Cambio de transcripción cancelado/)).toBeTruthy();
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [replacement] },
      });
    });
    expect(confirmation).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Seleccionar turnos de la transcripción/)).toBeNull();
    expect(screen.getByText(/Intervenciones \(1\/25\)/)).toBeTruthy();
  });

  it('does not automatically select original interpreter cues when a long SRT requires review', async () => {
    selectAudio();
    fireEvent.click(screen.getByLabelText(/Excluir intervenciones del intérprete original al importar/i));
    const source = new File(['srt'], 'large.srt', { type: 'text/plain' });
    const transcript = Array.from({ length: 27 }, (_, index) => {
      const start = String(index * 2).padStart(2, '0');
      const end = String(index * 2 + 1).padStart(2, '0');
      return `${index + 1}\n00:00:${start},000 --> 00:00:${end},000\n${index === 3 ? 'Interpreter' : 'Doctor'}: Scene ${index}`;
    }).join('\n\n');
    Object.defineProperty(source, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [source] },
      });
    });
    expect(screen.getByText(/27 turnos disponibles y 25 seleccionados/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Seleccionar turno 4' }) as HTMLInputElement).checked)
      .toBe(false);
  });

  it('imports explicitly labelled profiles and languages without guessing numbered voices', async () => {
    selectAudio();
    const source = new File(['mock'], 'dialogue.srt', { type: 'text/plain' });
    const labels = ['Cliente · EN', 'Hispanohablante (ES)', 'Speaker 1 (ES)', 'Paciente (EN)', 'Doctor'];
    const transcript = labels.map((label, i) =>
      `${i+1}\n00:00:0${i*2},000 --> 00:00:0${i*2+1},000\n${label}: Example`).join('\n\n');
    Object.defineProperty(source, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [source] },
      });
    });
    expect(roles()).toEqual(['doctor','patient','unknown','patient','doctor']);
    // The numbered label explicitly declares ES, but must never infer a role.
    expect(languages()).toEqual(['en','es','es','en','unknown']);
    expect(metadata(profileGroups()[2])).toEqual({ role: 'unknown', language: 'es' });
    expect(within(profileGroups()[3]).getByText('Perfil o idioma pendiente de revisar')).toBeTruthy();
    expect(screen.queryByText(/Speaker 1 \(ES\) · 3/)).toBeNull();
  });

  it('updates generated titles without another click but respects manual titles', async () => {
    selectAudio();
    const subtitle = new File(['mock'], 'dialogue.srt', { type: 'text/plain' });
    Object.defineProperty(subtitle, 'text', { value: async () =>
      '1\n00:00:00,000 --> 00:00:02,000\nDoctor: Hello', configurable: true });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [subtitle] },
      });
    });

    chooseProfile('doctor');
    const title = screen.getByLabelText('Título') as HTMLInputElement;
    expect(title.value).toBe('Doctor · 1 (EN)');
    fireEvent.change(title, { target: { value: 'Consulta personalizada' } });
    chooseProfile('patient');
    expect(title.value).toBe('Consulta personalizada');
  });

}, 20_000);
