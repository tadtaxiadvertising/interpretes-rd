// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RoleplayStudioPage from './page';

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) =>
    <a href={href} {...props}>{children}</a>,
}));

  // Heavy studio suite: 68-turn and long-flow scenarios; 20s budget.
describe('Audio Studio stale subtitle playback requests', () => {
  beforeEach(() => {
    // Legacy-view coverage explicitly opts into the alternative layout.
    sessionStorage.setItem('studio-guided-view','full');
    let id = 0;
    vi.stubGlobal('crypto', { randomUUID: () => 'cue-preview-' + ++id });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true, value: vi.fn(() => 'blob:cue-preview'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true, value: vi.fn(),
    });
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    sessionStorage.removeItem('studio-guided-view');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const importReview = async (count = 30, line = 'Doctor: Reference') => {
    const { container } = render(<RoleplayStudioPage />);
    fireEvent.change(screen.getByLabelText(/Grabación original MP3/i), {
      target: { files: [new File(['ID3'], 'recording.mp3', { type: 'audio/mpeg' })] },
    });
    const player = container.querySelector('audio')!;
    Object.defineProperty(player, 'duration', { configurable: true, value: Math.max(120, count * 3) });
    fireEvent.loadedMetadata(player);

    const stamp = (seconds: number) => '00:' +
      String(Math.floor(seconds / 60)).padStart(2, '0') + ':' +
      String(seconds % 60).padStart(2, '0') + ',000';
    const transcript = Array.from({ length: count }, (_, index) => [
      String(index + 1),
      stamp(index * 3) + ' --> ' + stamp(index * 3 + 2),
      line,
    ].join('\n')).join('\n\n');
    const file = new File(['fixture'], 'transcript.srt', { type: 'text/plain' });
    Object.defineProperty(file, 'text', { value: async () => transcript });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [file] },
      });
      await Promise.resolve();
    });
    expect(screen.getByText(new RegExp(count + ' turnos disponibles y 25 seleccionados'))).toBeTruthy();
    return player;
  };

  it('reviews 68 compatible guided turns above 15 minutes and retains keyboard control after mouse actions', async () => {
    sessionStorage.removeItem('studio-guided-view');
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const { container } = render(<RoleplayStudioPage />);
    fireEvent.change(screen.getByLabelText(/Grabación original MP3/i), {
      target: { files: [new File(['ID3'], 'guided-keyboard.mp3', { type: 'audio/mpeg' })] },
    });
    const player = container.querySelector('audio')!;
    Object.defineProperty(player, 'duration', { configurable: true, value: 1500 });
    fireEvent.loadedMetadata(player);
    const stamp = (seconds: number) => '00:' + String(Math.floor(seconds / 60)).padStart(2, '0') +
      ':' + String(seconds % 60).padStart(2, '0') + ',000';
    const content = Array.from({ length: 68 }, (_, i) =>
      (i + 1) + '\n' + stamp(i * 22) + ' --> ' + stamp(i * 22 + (i === 0 ? 1 : 20)) +
      '\nCliente (en): Example ' + i).join('\n\n');
    const file = new File(['srt'], 'guided-keyboard.srt', { type: 'text/plain' });
    Object.defineProperty(file, 'text', { value: async () => content });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [file] },
      });
    });
    expect(screen.getByText(/68 turnos disponibles y 68 seleccionados/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Aplicar selección al editor (68)' })).toHaveProperty('disabled', false);
    const section = container.querySelector<HTMLElement>('#studio-transcript-review')!;
    const key = (value: string, target: Element = document.activeElement!) => fireEvent.keyDown(target, { key: value });
    const listen = screen.getByRole('button', { name: 'Escuchar solo turno 1' });
    listen.focus();
    fireEvent.click(listen);
    expect(document.activeElement).toBe(section);
    expect(player.currentTime).toBe(0);
    key('ArrowRight');
    expect(player.currentTime).toBe(2); // Do not clamp to the one-second subtitle.
    key('e');
    expect(player.currentTime).toBe(0);
    player.currentTime = 0.5;
    key('E'); // Restart even if already auditioning this cue.
    expect(player.currentTime).toBe(0);
    key(' ');
    expect(screen.queryByText(/Escuchando turno 1 ·/)).toBeNull();
    const next = screen.getByRole('button', { name: 'Siguiente turno de transcripción' });
    next.focus();
    fireEvent.click(next);
    expect(document.activeElement).toBe(section);
    key('A');
    expect(screen.getByRole('button', { name: 'Hispanohablante · es' }).getAttribute('aria-pressed')).toBe('true');
    key('Enter');
    expect(screen.getByText('Turno de teclado: 3')).toBeTruthy();
    key('r');
    key('w');
    expect(screen.getByText('Turno de teclado: 4')).toBeTruthy();
    expect(player.currentTime).toBe(66);
    key('r');
    const picker = screen.getByRole('combobox', { name: 'Ir a turno de transcripción' });
    picker.focus();
    fireEvent.change(picker, { target: { value: '59' } });
    expect(screen.getByText('Turno de teclado: 60')).toBeTruthy();
    key('Enter');
    expect(screen.getByText('Turno de teclado: 61')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Aplicar selección al editor (68)' })).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar selección al editor (68)' }));
    expect(screen.getByText(/Intervenciones \(68\/500\)/)).toBeTruthy();
  });

  it('applies more than 100 guided turns and jumps to the final transcript cue', async () => {
    sessionStorage.removeItem('studio-guided-view');
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const { container } = render(<RoleplayStudioPage />);
    fireEvent.change(screen.getByLabelText(/Grabación original MP3/i), {
      target: { files: [new File(['ID3'], 'expanded.mp3', { type: 'audio/mpeg' })] },
    });
    const player = container.querySelector('audio')!;
    Object.defineProperty(player, 'duration', { configurable: true, value: 300 });
    fireEvent.loadedMetadata(player);
    const stamp = (seconds: number) => '00:' + String(Math.floor(seconds / 60)).padStart(2, '0') +
      ':' + String(seconds % 60).padStart(2, '0') + ',000';
    const content = Array.from({ length: 120 }, (_, i) =>
      (i + 1) + '\n' + stamp(i * 2) + ' --> ' + stamp(i * 2 + 1) + '\nCliente (en): Synthetic').join('\n\n');
    const file = new File(['srt'], 'expanded.srt', { type: 'text/plain' });
    Object.defineProperty(file, 'text', { value: async () => content });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [file] },
      });
    });
    expect(screen.getByText(/120 turnos disponibles y 120 seleccionados/)).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Ir a turno de transcripción' }), { target: { value: '119' } });
    expect(screen.getByText('Turno de teclado: 120')).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(screen.getByText('Turno de teclado: 120')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar selección al editor (120)' }));
    expect(screen.getByText(/Intervenciones \(120\/500\)/)).toBeTruthy();
  });

  it('preserves the source and review across guided stages and returns to the full view', async () => {
    const player = await importReview();
    fireEvent.click(screen.getByRole('button',{name:'Iniciar flujo guiado'}));
    const nav = screen.getByRole('navigation',{name:'Etapas del flujo guiado'});
    expect(within(nav).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('2');
    expect(screen.queryByRole('heading',{name:'Intervenciones (0/25)'})).toBeNull();
    expect(screen.getByRole('heading',{name:'Seleccionar turnos de la transcripción'})).toBeTruthy();
    const cue = screen.getByRole('checkbox',{name:'Seleccionar turno 1'}) as HTMLInputElement;
    const wasChecked = cue.checked;
    const reviewNav=screen.getByRole('navigation',{name:'Revisión individual de transcripción'});
    expect(screen.queryByRole('checkbox',{name:'Seleccionar turno 2'})).toBeNull();
    fireEvent.click(within(reviewNav).getByRole('button',{name:'Siguiente turno de transcripción'}));
    expect(screen.getByRole('checkbox',{name:'Seleccionar turno 2'})).toBeTruthy();
    expect(screen.queryByRole('checkbox',{name:'Seleccionar turno 1'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Ver lista de turnos'}));
    expect(screen.getByRole('checkbox',{name:'Seleccionar turno 1'})).toHaveProperty('checked',wasChecked);
    fireEvent.click(screen.getByRole('button',{name:'Revisar un turno'}));
    fireEvent.click(within(screen.getByRole('navigation',{name:'Revisión individual de transcripción'})).getByRole('button',{name:'Anterior turno de transcripción'}));
    expect(screen.getByRole('checkbox',{name:'Seleccionar turno 1'})).toHaveProperty('checked',wasChecked);
    expect(screen.getByText(/30 turnos disponibles y 25 seleccionados/)).toBeTruthy();
    fireEvent.click(within(nav).getByRole('button',{name:/1. Grabación/}));
    expect(screen.queryByRole('heading',{name:'Seleccionar turnos de la transcripción'})).toBeNull();
    expect(player.isConnected).toBe(true);
    fireEvent.click(within(nav).getByRole('button',{name:/Siguiente: Transcripción/}));
    expect(screen.getByRole('checkbox',{name:'Seleccionar turno 1'})).toHaveProperty('checked',wasChecked);
    expect(player.isConnected).toBe(true);
    fireEvent.click(within(nav).getByRole('button',{name:/3. Intervenciones/}));
    const tools=screen.getByRole('button',{name:'Plegar herramientas'});
    expect(tools.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(tools);
    expect(screen.getByRole('button',{name:'Abrir herramientas'}).getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById('studio-guided-tools')?.hidden).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Abrir herramientas'}));
    expect(document.getElementById('studio-guided-tools')?.hidden).toBe(false);
    const waveform=screen.getByRole('button',{name:'Mostrar forma de onda y cobertura'});
    expect(document.getElementById('studio-waveform-panel')?.hidden).toBe(true);
    fireEvent.click(waveform);
    expect(document.getElementById('studio-waveform-panel')?.hidden).toBe(false);
    fireEvent.click(within(nav).getByRole('button',{name:/2. Transcripción/}));
    expect(screen.getByRole('checkbox',{name:'Seleccionar turno 1'})).toHaveProperty('checked',wasChecked);
    expect(player.isConnected).toBe(true);
    const transport=screen.getByRole('group',{name:'Transporte de la grabación'});
    fireEvent.click(within(transport).getByRole('button',{name:'Avanzar 5 segundos'}));
    expect(player.currentTime).toBe(5);
    expect(sessionStorage.getItem('studio-guided-view')).toBe('guided');
    fireEvent.click(screen.getByRole('button',{name:'Vista completa'}));
    expect(sessionStorage.getItem('studio-guided-view')).toBe('full');
    expect(screen.getByRole('heading',{name:'Intervenciones (0/25)'})).toBeTruthy();
    expect(player.isConnected).toBe(true);
  }, 20_000);

  it('keeps acoustically unresolved selections until individual review',async()=>{
    await importReview(30,'Reference without a speaker label');
    fireEvent.click(screen.getByRole('button',{name:'Limpiar selección SRT'}));
    fireEvent.click(screen.getByRole('checkbox',{name:'Seleccionar turno 1'}));
    const rttm=new File(['fixture'],'voices.rttm',{type:'text/plain'});
    Object.defineProperty(rttm,'text',{value:async()=>[
      'SPEAKER studio 1 0 2 <NA> <NA> a <NA> <NA>',
      'SPEAKER studio 1 0.5 1 <NA> <NA> b <NA> <NA>',
      'SPEAKER studio 1 3 2 <NA> <NA> a <NA> <NA>',
    ].join('\n')});
    fireEvent.click(screen.getByText('Grupos de voz · diarización local (RTTM)'));
    await act(async()=>{fireEvent.change(screen.getByLabelText('Importar grupos acústicos (.rttm)'),{target:{files:[rttm]}});await Promise.resolve();});
    vi.spyOn(window,'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button',{name:'Aplicar grupos revisables'}));
    expect(screen.getByRole('checkbox',{name:'Seleccionar turno 1'})).toHaveProperty('checked',true);
    expect(screen.getByRole('button',{name:'Aplicar selección al editor (1)'})).toHaveProperty('disabled',true);
    fireEvent.click(screen.getByRole('button',{name:'Iniciar flujo guiado'}));
    fireEvent.click(screen.getByRole('button',{name:'Revisar siguiente turno acústico seleccionado'}));
    const turn=screen.getByRole('group',{name:'Turno 1 de transcripción'});
    expect(within(turn).getByText(/Más de un grupo acústico intersecta/)).toBeTruthy();
    expect(within(turn).getByRole('button',{name:'He escuchado y revisado este turno'})).toHaveProperty('disabled',true);
    fireEvent.click(within(turn).getByRole('button',{name:'Cliente · en'}));
    expect(screen.getByRole('button',{name:'Aplicar selección al editor (1)'})).toHaveProperty('disabled',true);
    fireEvent.click(within(turn).getByRole('button',{name:'He escuchado y revisado este turno'}));
    expect(screen.getByRole('button',{name:'Aplicar selección al editor (1)'})).toHaveProperty('disabled',false);
    expect(screen.getByRole('checkbox',{name:'Seleccionar turno 1'})).toHaveProperty('checked',true);
  });

  it('separates final quality and package preparation without initiating assignment', async () => {
    await importReview();
    fireEvent.click(screen.getByRole('button',{name:'Iniciar flujo guiado'}));
    fireEvent.click(screen.getByRole('button',{name:/Aplicar selección al editor/}));
    const nav=screen.getByRole('navigation',{name:'Etapas del flujo guiado'});
    fireEvent.click(within(nav).getByRole('button',{name:/4. Exportación/}));
    const finalNav=screen.getByRole('navigation',{name:'Etapas de finalización'});
    expect(within(finalNav).getByRole('button',{name:/1. Calidad/}).getAttribute('aria-current')).toBe('step');
    expect(screen.getByRole('region',{name:'Calidad antes de publicar'})).toBeTruthy();
    expect(screen.queryByRole('heading',{name:'Preparar paquete del roleplay'})).toBeNull();
    expect(within(finalNav).getByRole('button',{name:/3. Asignación/})).toHaveProperty('disabled',true);
    fireEvent.click(within(finalNav).getByRole('button',{name:'Siguiente: Preparación'}));
    expect(screen.queryByRole('region',{name:'Calidad antes de publicar'})).toBeNull();
    expect(screen.getByRole('heading',{name:'Preparar paquete del roleplay'})).toBeTruthy();
    expect(within(finalNav).getByRole('button',{name:'Siguiente: Asignación'})).toHaveProperty('disabled',true);
    expect(screen.queryByRole('link',{name:'Continuar a asignación'})).toBeNull();
    fireEvent.click(within(finalNav).getByRole('button',{name:'Anterior paso de finalización'}));
    expect(screen.getByRole('region',{name:'Calidad antes de publicar'})).toBeTruthy();
  });

  it('navigates across pages in guided review without changing the global selection', async () => {
    await importReview(65);
    fireEvent.click(screen.getByRole('button',{name:'Iniciar flujo guiado'}));
    const nav=screen.getByRole('navigation',{name:'Revisión individual de transcripción'});
    fireEvent.change(within(nav).getByRole('combobox',{name:'Ir a turno de transcripción'}),{target:{value:'59'}});
    expect(screen.getByRole('checkbox',{name:'Seleccionar turno 60'})).toBeTruthy();
    fireEvent.click(within(nav).getByRole('button',{name:'Siguiente turno de transcripción'}));
    expect(screen.getByRole('checkbox',{name:'Seleccionar turno 61'})).toBeTruthy();
    fireEvent.click(within(nav).getByRole('button',{name:'Anterior turno de transcripción'}));
    expect(screen.getByRole('checkbox',{name:'Seleccionar turno 60'})).toBeTruthy();
    expect(screen.getByText(/65 turnos disponibles y 25 seleccionados/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Filtros y selección'}));
    fireEvent.change(screen.getByRole('searchbox',{name:'Buscar turnos en transcripción'}),{target:{value:'sin-coincidencias-zxyz'}});
    expect(screen.queryByRole('navigation',{name:'Revisión individual de transcripción'})).toBeNull();
    expect(screen.getByRole('button',{name:'Ajusta los filtros para continuar'})).toHaveProperty('disabled',true);
    fireEvent.click(screen.getByRole('button',{name:'Restablecer filtros SRT'}));
    expect(screen.getByRole('navigation',{name:'Revisión individual de transcripción'})).toBeTruthy();
    expect(screen.getByText(/65 turnos disponibles y 25 seleccionados/)).toBeTruthy();
  });

  it('assigns editorial roles before applying and excludes a marked interpreter from selection', async () => {
    await importReview();
    const first = screen.getByRole('group', { name: 'Asignar perfil al turno 1' });
    const second = screen.getByRole('group', { name: 'Asignar perfil al turno 2' });
    const original = screen.getByRole('checkbox', { name: 'Seleccionar turno 1' });
    // Representative selection is not guaranteed to contain the first cue.
    // Make the precondition explicit without modifying the algorithm.
    if (!(original as HTMLInputElement).checked) {
      const selected = screen.getAllByRole('checkbox', { name: /^Seleccionar turno \d+$/ }).find(input => (input as HTMLInputElement).checked);
      expect(selected).toBeTruthy();
      fireEvent.click(selected!);
      fireEvent.click(original);
    }
    expect(original).toHaveProperty('checked', true);
    fireEvent.click(within(first).getByRole('button', { name: 'Intérprete original' }));
    expect(within(first).getByRole('button', { name: 'Intérprete original' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })).toHaveProperty('checked', false);
    const interpreterLanguage = screen.getByRole('group', { name: 'Idioma del intérprete, turno 1' });
    fireEvent.click(within(interpreterLanguage).getByRole('button',{name:'Español'}));
    expect(within(interpreterLanguage).getByRole('button',{name:'Español'}).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(first).getByRole('button',{name:'Intérprete original'}));
    expect(within(interpreterLanguage).getByRole('button',{name:'Español'}).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(interpreterLanguage).getByRole('button',{name:'Inglés'}));
    expect(within(interpreterLanguage).getByRole('button',{name:'Inglés'}).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('checkbox', { name: 'Seleccionar turno 1' })).toHaveProperty('checked', false);
    fireEvent.click(within(second).getByRole('button', { name: 'Hispanohablante · es' }));
    expect(within(second).getByRole('button', { name: 'Hispanohablante · es' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Intervenciones (0/25)')).toBeTruthy();
  });

  it('ignores a rejected old play request while the next cue is being previewed', async () => {
    let rejectOld: (reason?: unknown) => void = () => {};
    const first = new Promise<void>((_resolve, reject) => { rejectOld = reject; });
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementationOnce(() => first)
      .mockResolvedValue(undefined);
    const player = await importReview();
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 2' }));
    expect(play).toHaveBeenCalledTimes(2);
    expect(player.currentTime).toBe(3);

    await act(async () => {
      rejectOld(new Error('Interrupted by a new play request'));
      await Promise.resolve();
    });

    expect(screen.getByRole('button', { name: 'Detener escucha de turno 2' })).toBeTruthy();
    expect(screen.queryByText('No fue posible escuchar este turno de la transcripción.')).toBeNull();
    player.currentTime = 5;
    fireEvent.timeUpdate(player);
    expect(screen.getByRole('button', { name: 'Escuchar solo turno 2' })).toBeTruthy();
    expect(screen.getByText('Intervenciones (0/25)')).toBeTruthy();
  });

  it('does not surface a late playback error after the operator stops listening', async () => {
    let rejectOld: (reason?: unknown) => void = () => {};
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => { rejectOld = reject; }),
    );
    await importReview();
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Detener escucha de turno 1' }));
    await act(async () => {
      rejectOld(new Error('Playback interrupted by stop'));
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Escuchar solo turno 1' })).toBeTruthy();
    expect(screen.queryByText('No fue posible escuchar este turno de la transcripción.')).toBeNull();
    expect(screen.getByText('Intervenciones (0/25)')).toBeTruthy();
  });

  it('ignores queued pause and ended events when a newer subtitle is already playing', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const player = await importReview();

    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 2' }));
    expect(player.currentTime).toBe(3);
    expect(screen.getByRole('button', { name: 'Detener escucha de turno 2' })).toBeTruthy();

    // A previous pause/ended event may be delivered after the second
    // play() has resumed the same HTMLAudioElement.
    Object.defineProperty(player, 'paused', { configurable: true, value: false });
    Object.defineProperty(player, 'ended', { configurable: true, value: false });
    fireEvent.pause(player);
    fireEvent.ended(player);
    expect(screen.getByRole('button', { name: 'Detener escucha de turno 2' })).toBeTruthy();
    player.currentTime = 5;
    fireEvent.timeUpdate(player);
    expect(screen.getByRole('button', { name: 'Escuchar solo turno 2' })).toBeTruthy();
    expect(screen.getByText('Intervenciones (0/25)')).toBeTruthy();
  });

  it('still stops a preview on a real media pause or ended event', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const player = await importReview();

    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 1' }));
    Object.defineProperty(player, 'paused', { configurable: true, value: true });
    fireEvent.pause(player);
    expect(screen.getByRole('button', { name: 'Escuchar solo turno 1' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 2' }));
    Object.defineProperty(player, 'ended', { configurable: true, value: true });
    fireEvent.ended(player);
    expect(screen.getByRole('button', { name: 'Escuchar solo turno 2' })).toBeTruthy();
  });
  it('ignores an old media error event when a newer SRT turn is healthy', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const player = await importReview();

    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 2' }));
    Object.defineProperty(player, 'error', { configurable: true, value: null });
    fireEvent.error(player);

    expect(screen.getByRole('button', { name: 'Detener escucha de turno 2' })).toBeTruthy();
    expect(screen.queryByText(/El navegador no puede decodificar esta grabación/)).toBeNull();
    player.currentTime = 5;
    fireEvent.timeUpdate(player);
    expect(screen.getByRole('button', { name: 'Escuchar solo turno 2' })).toBeTruthy();
    expect(screen.getByText('Intervenciones (0/25)')).toBeTruthy();
  });

  it('stops bounded SRT preview and reports a genuine media decoding error', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const player = await importReview();

    fireEvent.click(screen.getByRole('button', { name: 'Escuchar solo turno 1' }));
    Object.defineProperty(player, 'error', {
      configurable: true, value: { code: 3 },
    });
    fireEvent.error(player);

    expect(screen.getByText(/El navegador no puede decodificar esta grabación/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Detener escucha de turno 1' })).toBeNull();
    expect(screen.queryByText('Intervenciones (0/25)')).toBeNull();
  });

}, 20_000);
