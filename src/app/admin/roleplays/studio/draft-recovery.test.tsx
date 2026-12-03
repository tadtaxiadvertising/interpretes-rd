// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStudioDraft, sha256StudioAudio } from '@/lib/roleplay-studio/draft';
import { createLongMediaDraft, fingerprintLocalMedia } from '@/lib/roleplay-studio/long-media';
import RoleplayStudioPage from './page';

const hash = 'ab'.repeat(32);

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) =>
    <a href={href}>{children}</a>,
}));
vi.mock('@/lib/roleplay-studio/draft', async () => {
  const actual = await vi.importActual<typeof import('@/lib/roleplay-studio/draft')>(
    '@/lib/roleplay-studio/draft',
  );
  return { ...actual, sha256StudioAudio: vi.fn(async () => hash) };
});
vi.mock('@/lib/roleplay-studio/long-media', async () => {
  const actual = await vi.importActual<typeof import('@/lib/roleplay-studio/long-media')>(
    '@/lib/roleplay-studio/long-media',
  );
  return { ...actual, fingerprintLocalMedia: vi.fn(async () => hash) };
});

describe('Roleplay Studio editable project recovery', () => {
  beforeEach(() => {
    // Legacy-view coverage explicitly opts into the alternative layout.
    sessionStorage.setItem('studio-guided-view','full');
    let id = 0;
    vi.stubGlobal('crypto', { randomUUID: () => 'draft-' + ++id });
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:studio') });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(sha256StudioAudio).mockResolvedValue(hash);
    vi.mocked(sha256StudioAudio).mockClear();
    vi.mocked(fingerprintLocalMedia).mockResolvedValue(hash);
    vi.mocked(fingerprintLocalMedia).mockClear();
  });
  afterEach(() => {
    sessionStorage.removeItem('studio-guided-view');
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function selectSource(filename = 'medical.mp3') {
    const { container } = render(<RoleplayStudioPage />);
    const upload = screen.getByLabelText(/Grabación original MP3/i);
    fireEvent.change(upload, { target: { files: [new File(['ID3'], filename, { type: 'audio/mpeg' })] } });
    const player = container.querySelector('audio')!;
    Object.defineProperty(player, 'duration', { configurable: true, value: 90 });
    fireEvent.loadedMetadata(player);
    // These tests verify compatibility with the previous complete-SHA256
    // server ZIP project format. The production editor now defaults to a
    // local short-MP3 project, so opt into the legacy mode explicitly.
    fireEvent.click(screen.getByRole('radio', { name: /Servidor \(opcional\)/i }));
    return { upload, player };
  }

  function project(title = 'Paciente · 1 (ES)', sourceHash = hash) {
    const draft = createStudioDraft(3, sourceHash, [{
      title, start: 0, end: 10,
      scriptPrompt: 'Interpretar con fidelidad',
      responseLimit: 120, speakerRole: 'patient', language: 'es',
    }], 90);
    const file = new File(['project'], 'roleplay-studio-proyecto.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { configurable: true, value: async () => JSON.stringify(draft) });
    return file;
  }

  it('reopens a short MP3 as a local project without uploading or restoring captions', async () => {
    selectSource();
    fireEvent.click(screen.getByRole('radio', { name: /Local \(predeterminado\)/i }));
    const source = createLongMediaDraft(3, hash, [{
      title: 'Médico · local', start: 1.5, end: 5.5,
      scriptPrompt: 'Interpretar', responseLimit: 120,
      speakerRole: 'doctor', language: 'es',
    }], 90);
    const file = new File(['local project'], 'roleplay-studio-proyecto-largo.json', {
      type: 'application/json',
    });
    Object.defineProperty(file, 'text', {
      configurable: true, value: async () => JSON.stringify(source),
    });
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [file] },
      });
    });
    expect(screen.getByText(/Proyecto vinculado por tamaño, duración y huella parcial/i)).toBeTruthy();
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Médico · local');
    expect(screen.queryByText(/Transcripción de referencia · solo editor/i)).toBeNull();
    expect(vi.mocked(fingerprintLocalMedia)).toHaveBeenCalledOnce();
    expect(vi.mocked(sha256StudioAudio)).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('opens an older complete-SHA256 project without leaving local-first mode or uploading the MP3', async () => {
    selectSource();
    fireEvent.click(screen.getByRole('radio', { name: /Local \(predeterminado\)/i }));
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project('Paciente · antiguo')] },
      });
    });
    expect(screen.getByText(/Proyecto verificado con SHA-256 completo y restaurado: 1 intervenciones/)).toBeTruthy();
    expect((screen.getByRole('radio', { name: /Local \(predeterminado\)/i }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Paciente · antiguo');
    expect(vi.mocked(sha256StudioAudio)).toHaveBeenCalledOnce();
    expect(vi.mocked(fingerprintLocalMedia)).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('opens a sampled local project even when the MP3 server mode is selected', async () => {
    selectSource(); // Existing compatibility mode: server selected.
    const draft = createLongMediaDraft(3, hash, [{
      title: 'Doctor · sampled', start: 4, end: 6,
      scriptPrompt: '', responseLimit: 120,
      speakerRole: 'doctor', language: 'en',
    }], 90);
    const file = new File(['local project'], 'project.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', {
      configurable: true, value: async () => JSON.stringify(draft),
    });
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [file] },
      });
    });
    expect(screen.getByText(/Proyecto vinculado por tamaño, duración y huella parcial/)).toBeTruthy();
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Doctor · sampled');
    expect((screen.getByRole('radio', { name: /Servidor \(opcional\)/i }) as HTMLInputElement).checked).toBe(true);
    expect(vi.mocked(fingerprintLocalMedia)).toHaveBeenCalledOnce();
    expect(vi.mocked(sha256StudioAudio)).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('forces local export when opening v2, even after separating its cuts', async () => {
    selectSource(); // Simulate server explicitly enabled before opening.
    const compound = createLongMediaDraft(3, hash, [{
      title: 'Médico · compuesto', start: 0, end: 45,
      ranges: [{ start: 0, end: 10 }, { start: 40, end: 45 }],
      scriptPrompt: '', responseLimit: 120, speakerRole: 'doctor', language: 'en',
    }], 90);
    expect(compound.version).toBe(2);
    const file = new File(['v2 project'], 'project-v2.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', {
      configurable: true, value: async () => JSON.stringify(compound),
    });
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [file] },
      });
    });
    expect(screen.getByText(/Proyecto v2 restaurado/)).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /Servidor \(opcional\)/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Separar cortes de intervención 1/ }));
    expect((screen.getByRole('radio', { name: /Local \(predeterminado\)/i }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('radio', { name: /Servidor \(opcional\)/i }) as HTMLInputElement).checked).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects an old complete-hash project for a long MP3 before allocating the whole source', async () => {
    const { player } = selectSource();
    Object.defineProperty(player, 'duration', { configurable: true, value: 7201 });
    fireEvent.loadedMetadata(player);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project('Legacy long')] },
      });
    });
    expect(screen.getByRole('alert').textContent).toMatch(/solo admite MP3 de hasta 15 MiB y 2 horas/);
    expect(vi.mocked(sha256StudioAudio)).not.toHaveBeenCalled();
    expect(vi.mocked(fingerprintLocalMedia)).not.toHaveBeenCalled();
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
  });

  it('rejects unknown project formats before hashing media or overwriting current edits', async () => {
    selectSource();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const file = new File(['unsupported'], 'project.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', {
      configurable: true, value: async () => JSON.stringify({ format: 'different-product', version: 1 }),
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [file] },
      });
    });
    expect(screen.getByRole('alert').textContent).toMatch(/no es compatible/);
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Intervención 1');
    expect(window.confirm).not.toHaveBeenCalled();
    expect(vi.mocked(fingerprintLocalMedia)).not.toHaveBeenCalled();
    expect(vi.mocked(sha256StudioAudio)).not.toHaveBeenCalled();
  });

  it('restores verified segment metadata from a project without restoring private captions', async () => {
    selectSource();
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project()] },
      });
    });
    expect(screen.getByText(/Proyecto verificado con SHA-256 completo y restaurado: 1 intervenciones/)).toBeTruthy();
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Paciente · 1 (ES)');
    expect(screen.getByDisplayValue('Interpretar con fidelidad')).toBeTruthy();
    expect(screen.queryByText(/Transcripción de referencia · solo editor/)).toBeNull();
  });

  it('keeps existing edits when the administrator declines a valid project replacement', async () => {
    selectSource();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const originalTitle = screen.getByLabelText('Título') as HTMLInputElement;
    fireEvent.change(originalTitle, { target: { value: 'Edición sin guardar' } });
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project('Nuevo borrador válido')] },
      });
    });
    expect(window.confirm).toHaveBeenCalledOnce();
    expect(screen.getByText(/Importación cancelada/)).toBeTruthy();
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Edición sin guardar');
    expect(screen.getByText(/Intervenciones \(1\/25\)/)).toBeTruthy();
    expect(screen.queryByDisplayValue('Nuevo borrador válido')).toBeNull();
    expect(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i)).not.toHaveProperty('disabled', true);
  });

  it('replaces current edits only after accepting a verified project', async () => {
    selectSource();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const originalTitle = screen.getByLabelText('Título') as HTMLInputElement;
    fireEvent.change(originalTitle, { target: { value: 'Edición anterior' } });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project('Borrador aprobado')] },
      });
    });
    expect(window.confirm).toHaveBeenCalledOnce();
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Borrador aprobado');
    expect(screen.queryByDisplayValue('Edición anterior')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Deshacer apertura de proyecto JSON' }));
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Edición anterior');
    expect(screen.queryByDisplayValue('Borrador aprobado')).toBeNull();
    expect(screen.getByText(/Apertura del proyecto deshecha/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Deshacer apertura de proyecto JSON' })).toBeNull();
    // Undo is a local snapshot restore; it never needs another media hash.
    expect(sha256StudioAudio).toHaveBeenCalledOnce();
  });

  it('restores the SRT candidate review and private references after undoing a verified JSON project', async () => {
    selectSource();
    const first = new File(['source'], 'private.srt', { type: 'text/plain' });
    Object.defineProperty(first, 'text', { configurable: true, value: async () =>
      '1\n00:00:00,000 --> 00:00:10,000\nDoctor: Private reference to preserve',
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [first] },
      });
    });
    fireEvent.change(screen.getByLabelText('Título'), {
      target: { value: 'Corte editado antes del JSON' },
    });
    const stamp = (seconds: number) =>
      '00:' + String(Math.floor(seconds / 60)).padStart(2, '0') +
      ':' + String(seconds % 60).padStart(2, '0') + ',000';
    const longSrt = Array.from({ length: 26 }, (_, index) =>
      String(index + 1) + '\n' + stamp(index * 3) + ' --> ' +
      stamp(index * 3 + 1) + '\nDoctor: Candidate ' + (index + 1)).join('\n\n');
    const pending = new File(['srt'], 'pending.srt', { type: 'text/plain' });
    Object.defineProperty(pending, 'text', {
      configurable: true, value: async () => longSrt,
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Opcional: importar tiempos de transcripción/i), {
        target: { files: [pending] },
      });
    });
    expect(screen.getByText('Seleccionar turnos de la transcripción')).toBeTruthy();
    expect(screen.getByText(/26 turnos disponibles y 25 seleccionados/)).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar turnos en transcripción' }), {
      target: { value: 'Candidate 2' },
    });

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project('Proyecto externo validado')] },
      });
    });
    expect(window.confirm).toHaveBeenCalledOnce();
    expect(screen.queryByText('Seleccionar turnos de la transcripción')).toBeNull();
    expect((screen.getByLabelText('Título') as HTMLInputElement).value)
      .toBe('Proyecto externo validado');
    expect(screen.queryByText('Doctor: Private reference to preserve')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Deshacer apertura de proyecto JSON' }));
    expect((screen.getByLabelText('Título') as HTMLInputElement).value)
      .toBe('Corte editado antes del JSON');
    expect(screen.getByText('Doctor: Private reference to preserve')).toBeTruthy();
    expect(screen.getByText('Seleccionar turnos de la transcripción')).toBeTruthy();
    expect(screen.getByText(/26 turnos disponibles y 25 seleccionados/)).toBeTruthy();
    expect((screen.getByRole('searchbox', {
      name: 'Buscar turnos en transcripción',
    }) as HTMLInputElement).value).toBe('Candidate 2');
    expect(sha256StudioAudio).toHaveBeenCalledOnce();
  });

  it('asks before replacing an empty JSON editor that still has recoverable undo work', async () => {
    const { upload } = selectSource();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.change(screen.getByLabelText('Título'), {
      target: { value: 'Edición privada recuperable' },
    });
    // An empty but valid project is a realistic reset. The visible editor is
    // empty afterwards, but undo still owns the previous unsaved work.
    const empty = createStudioDraft(3, hash, [], 90);
    const file = new File(['empty'], 'empty.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', {
      configurable: true, value: async () => JSON.stringify(empty),
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [file] },
      });
    });
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Deshacer apertura de proyecto JSON' })).toBeTruthy();
    expect(screen.getByLabelText('Contenido no incluido en el proyecto JSON').textContent)
      .toContain('historial de «Deshacer»');

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    // Opening another valid JSON also requires approval when all remaining
    // work is in history rather than in the visible editor.
    vi.mocked(window.confirm).mockClear();
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project('Proyecto no autorizado')] },
      });
    });
    expect(window.confirm).toHaveBeenCalledOnce();
    expect(screen.getByText(/Importación cancelada/)).toBeTruthy();
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
    expect(screen.queryByDisplayValue('Proyecto no autorizado')).toBeNull();
    expect(screen.getByRole('button', { name: 'Deshacer apertura de proyecto JSON' })).toBeTruthy();

    vi.mocked(window.confirm).mockClear();
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.change(upload, {
      target: { files: [new File(['ID4'], 'different.mp3', { type: 'audio/mpeg' })] },
    });
    expect(window.confirm).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Deshacer apertura de proyecto JSON' })).toBeTruthy();
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Deshacer apertura de proyecto JSON' }));
    expect((screen.getByLabelText('Título') as HTMLInputElement).value)
      .toBe('Edición privada recuperable');
    expect(screen.getByText(/Intervenciones \(1\/25\)/)).toBeTruthy();
  });

  it('never changes a prior server choice when rejecting a verified compound v2 draft', async () => {
    selectSource();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    const source = createLongMediaDraft(3, hash, [{
      title: 'Médico compuesto', start: 0, end: 45,
      ranges: [{ start: 0, end: 10 }, { start: 40, end: 45 }],
      scriptPrompt: '', responseLimit: 120, speakerRole: 'doctor', language: 'en',
    }], 90);
    const file = new File(['v2 project'], 'project-v2.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { configurable: true, value: async () => JSON.stringify(source) });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [file] },
      });
    });
    expect(window.confirm).toHaveBeenCalledOnce();
    expect((screen.getByRole('radio', { name: /Servidor \(opcional\)/i }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Intervención 1');
    expect(screen.queryByText(/Proyecto v2 restaurado/)).toBeNull();
  });

  it('stops stale clip preview only after accepting a verified JSON replacement', async () => {
    selectSource();
    // A single edited cut verifies rejection/acceptance without ambiguous controls.
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    expect(screen.getByRole('button', { name: 'Escuchar fragmento de intervención 1' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Escuchar fragmento de intervención 1' }));
    const pause = vi.mocked(HTMLMediaElement.prototype.pause);
    pause.mockClear();
    vi.mocked(window.confirm).mockReturnValueOnce(false);

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project('Draft not accepted')] },
      });
    });
    expect(window.confirm).toHaveBeenCalledOnce();
    expect(pause).not.toHaveBeenCalled();
    expect((screen.getAllByLabelText('Título')[0] as HTMLInputElement).value).toBe('Intervención 1');

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project('Draft accepted')] },
      });
    });
    expect(window.confirm).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalled();
    expect((screen.getAllByLabelText('Título')[0] as HTMLInputElement).value).toBe('Draft accepted');
  });

  it('preserves proposals on rejected JSON import and clears them on accepted recovery', async () => {
    selectSource();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar intervenciones' }), {
      target: { value: 'Edición anterior' },
    });
    const request = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        durationSeconds: 90,
        silences: [{ start: 2, end: 3 }, { start: 8, end: 9 }],
      }),
    }));
    vi.stubGlobal('fetch', request);
    fireEvent.click(screen.getByRole('checkbox', {
      name: /Autorizo subir este MP3 al servidor para detectar pausas/,
    }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Detectar pausas en servidor/i }));
    });
    expect(screen.getByRole('button', { name: /Reemplazar con .* cortes sugeridos/i })).toBeTruthy();

    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project('Nuevo proyecto')] },
      });
    });
    expect(screen.getByRole('button', { name: /Reemplazar con .* cortes sugeridos/i })).toBeTruthy();
    expect((screen.getByRole('searchbox', {
      name: 'Buscar intervenciones',
    }) as HTMLInputElement).value).toBe('Edición anterior');

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project('Nuevo proyecto')] },
      });
    });
    expect(screen.queryByRole('button', { name: /Reemplazar con .* cortes sugeridos/i })).toBeNull();
    expect(screen.queryByText(/2 pausas detectadas/i)).toBeNull();
    expect((screen.getByRole('searchbox', {
      name: 'Buscar intervenciones',
    }) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Nuevo proyecto');
    expect(request).toHaveBeenCalledOnce();
  });

  it('rejects projects bound to another MP3 and preserves existing edits', async () => {
    selectSource();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    expect(screen.getByText(/Intervenciones \(1\/25\)/)).toBeTruthy();

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
        target: { files: [project('Incompatible', 'cd'.repeat(32))] },
      });
    });

    expect(screen.getByText(/Este proyecto pertenece a otro MP3/)).toBeTruthy();
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Intervención 1');
  });

  it('does not let an invalidated draft save block or release a newer save', async () => {
    const { upload } = selectSource();
    let finishOld!: (value: string) => void;
    let finishNew!: (value: string) => void;
    vi.mocked(sha256StudioAudio).mockImplementationOnce(() => new Promise<string>(resolve => { finishOld = resolve; }));
    vi.mocked(fingerprintLocalMedia).mockImplementationOnce(() => new Promise<string>(resolve => { finishNew = resolve; }));
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const attemptReload = () => {
      const event = new Event('app:before-version-reload', { cancelable: true });
      act(() => { window.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar proyecto JSON' }));
    expect(sha256StudioAudio).toHaveBeenCalledOnce();
    expect(attemptReload()).toBe(true);

    vi.mocked(URL.createObjectURL).mockReturnValueOnce('blob:replacement-audio');
    fireEvent.change(upload, {
      target: { files: [new File(['ID4'], 'different.mp3', { type: 'audio/mpeg' })] },
    });
    const player = document.querySelector<HTMLAudioElement>('audio[controls]')!;
    Object.defineProperty(player, 'duration', { configurable: true, value: 90 });
    fireEvent.loadedMetadata(player);
    expect(attemptReload()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar proyecto JSON' }));
    expect(fingerprintLocalMedia).toHaveBeenCalledOnce();
    expect(attemptReload()).toBe(true);

    await act(async () => { finishOld(hash); });
    expect(download).not.toHaveBeenCalled();
    expect(attemptReload()).toBe(true);
    const verifyingButtons = screen.getAllByRole('button', { name: 'Verificando proyecto…' });
    expect(verifyingButtons).toHaveLength(2);
    for (const button of verifyingButtons) expect(button).toHaveProperty('disabled', true);
    expect(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i)).toHaveProperty('disabled', true);
    await act(async () => { finishNew(hash); });
    expect(download).toHaveBeenCalledOnce();
    expect(attemptReload()).toBe(false);
    expect(screen.getByRole('button', { name: 'Guardar proyecto JSON' })).toHaveProperty('disabled', false);
  });

  it('releases failed download resources and permits retrying the JSON save', async () => {
    selectSource();
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    const failedUrl = 'blob:failed-json-download';
    const retryUrl = 'blob:retried-json-download';
    vi.mocked(URL.createObjectURL).mockReturnValueOnce(failedUrl).mockReturnValueOnce(retryUrl);
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementationOnce(() => { throw new Error('Descarga interrumpida'); })
      .mockImplementation(() => {});
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Guardar proyecto JSON' }));
    });
    expect(download).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(failedUrl);
    expect(document.querySelector('a[download="roleplay-studio-proyecto.json"]')).toBeNull();
    expect(screen.getAllByText('Descarga interrumpida').length).toBeGreaterThan(0);
    expect(screen.getByText(/Intervenciones \(1\/25\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Guardar proyecto JSON' })).toHaveProperty('disabled', false);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Guardar proyecto JSON' }));
    });
    expect(download).toHaveBeenCalledTimes(2);
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(retryUrl);
    expect(document.querySelector('a[download="roleplay-studio-proyecto.json"]')).toBeNull();
    expect(screen.getAllByText(/Proyecto guardado localmente/).length).toBeGreaterThan(0);
  });

  it('does not download a stale project after leaving the editor during hashing', async () => {
    selectSource();
    let finishHash!: (value: string) => void;
    vi.mocked(sha256StudioAudio).mockImplementationOnce(() => new Promise<string>(resolve => { finishHash = resolve; }));
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar proyecto JSON' }));
    expect(sha256StudioAudio).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();

    // Next.js navigation can unmount the editor without a full page reload.
    cleanup();
    vi.mocked(URL.createObjectURL).mockClear();
    await act(async () => { finishHash(hash); });
    expect(download).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('discards an old project if the administrator loads a different audio during hashing', async () => {
    const { upload } = selectSource();
    let finishHash!: (value: string) => void;
    const hashPending = new Promise<string>(resolve => { finishHash = resolve; });
    vi.mocked(sha256StudioAudio).mockImplementationOnce(() => hashPending);

    fireEvent.change(screen.getByLabelText(/Abrir proyecto JSON de la grabación seleccionada/i), {
      target: { files: [project()] },
    });
    await act(async () => { await Promise.resolve(); });
    expect(sha256StudioAudio).toHaveBeenCalledTimes(1);

    vi.mocked(URL.createObjectURL).mockReturnValueOnce('blob:replacement-audio');
    fireEvent.change(upload, {
      target: { files: [new File(['ID4'], 'different.mp3', { type: 'audio/mpeg' })] },
    });
    const player = document.querySelector<HTMLAudioElement>('audio[controls]')!;
    Object.defineProperty(player, 'duration', { configurable: true, value: 90 });
    fireEvent.loadedMetadata(player);
    await act(async () => {
      finishHash(hash);
      await hashPending;
    });
    expect(screen.getByText(/Intervenciones \(0\/25\)/)).toBeTruthy();
    expect(screen.queryByText('Paciente · 1 (ES)')).toBeNull();
  });
});
