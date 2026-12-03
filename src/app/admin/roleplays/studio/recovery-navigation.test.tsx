// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openStudioRecovery, STUDIO_RECOVERY_KEY } from '@/lib/roleplay-studio/recovery';
import RoleplayStudioPage from './page';

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) =>
    <a href={href} {...props}>{children}</a>,
}));

vi.mock('@/lib/roleplay-studio/long-media', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/roleplay-studio/long-media')>(),
  fingerprintLocalMedia: vi.fn(async () => 'ab'.repeat(32)),
}));

beforeEach(() => {
    // Legacy-view coverage explicitly opts into the alternative layout.
    sessionStorage.setItem('studio-guided-view','full');
  localStorage.removeItem(STUDIO_RECOVERY_KEY);
  vi.useFakeTimers();
  vi.stubGlobal('crypto', { randomUUID: () => 'recovery-turn' });
  Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:studio-recovery'), configurable: true });
  Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => {
    sessionStorage.removeItem('studio-guided-view');
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.removeItem(STUDIO_RECOVERY_KEY);
});

async function setup(optIn = true) {
  const source = new File(['ID3'], 'recovery.mp3', { type: 'audio/mpeg' });
  const { container } = render(<RoleplayStudioPage />);
  fireEvent.change(screen.getByLabelText(/Grabación original MP3/i), { target: { files: [source] } });
  const player = container.querySelector('audio')!;
  Object.defineProperty(player, 'duration', { configurable: true, value: 120 });
  fireEvent.loadedMetadata(player);
  fireEvent.click(screen.getByRole('button', { name: /Añadir fragmento/i }));
  if (optIn) {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Activar guardado local' })); });
    expect(screen.getByRole('button', { name: 'Pausar guardado local' })).toBeTruthy();
    act(() => { vi.advanceTimersByTime(650); });
  }
  const edit = (title: string) => fireEvent.change(screen.getByLabelText('Título'), { target: { value: title } });
  const read = () => openStudioRecovery(localStorage.getItem(STUDIO_RECOVERY_KEY)!, source.size, 'ab'.repeat(32), 120);
  const leave = () => {
    const link = screen.getByRole('link', { name: 'Volver a roleplays' });
    // Avoid jsdom navigation while exercising the editor's actual click handler.
    link.setAttribute('href', '#');
    return fireEvent.click(link);
  };
  return { edit, read, leave };
}

describe('Audio Studio recovery on leaving', () => {
  it('flushes the latest edit before accepted internal navigation but not after refusal', async () => {
    const { edit, read, leave } = await setup();
    expect(read().segments[0].title).toBe('Intervención 1');
    edit('Última revisión');
    vi.mocked(window.confirm).mockReturnValue(false);
    expect(leave()).toBe(false);
    expect(read().segments[0].title).toBe('Intervención 1');
    vi.mocked(window.confirm).mockReturnValue(true);
    expect(leave()).toBe(true);
    expect(read().segments[0].title).toBe('Última revisión');
  });

  it('flushes pending changes before unload and preserves the existing warning', async () => {
    const { edit, read } = await setup();
    edit('Revisión antes de recargar');
    const event = new Event('beforeunload', { cancelable: true });
    act(() => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(read().segments[0].title).toBe('Revisión antes de recargar');
  });

  it('warns on a failed final write and lets the administrator stay in the editor', async () => {
    const { edit, read, leave } = await setup();
    edit('Cambio pendiente');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); });
    vi.mocked(window.confirm).mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(leave()).toBe(false);
    expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining('No se pudo actualizar el respaldo local'));
    expect(read().segments[0].title).toBe('Intervención 1');
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Cambio pendiente');
  });

  it('saves changes to the topic alone and restores the selection in a reopened editor', async () => {
    const { read } = await setup();
    fireEvent.change(screen.getByLabelText('Tema principal'), { target: { value: 'medical' } });
    act(() => { vi.advanceTimersByTime(650); });
    expect(read().editorialTopic).toEqual({ topic: 'medical', subtopic: '' });
    fireEvent.change(screen.getByLabelText('Subtema'), { target: { value: 'consultation' } });
    act(() => { vi.advanceTimersByTime(650); });
    expect(read().editorialTopic).toEqual({ topic: 'medical', subtopic: 'consultation' });
    cleanup();
    await setup(false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Recuperar respaldo local' })); });
    expect((screen.getByLabelText('Tema principal') as HTMLSelectElement).value).toBe('medical');
    expect((screen.getByLabelText('Subtema') as HTMLSelectElement).value).toBe('consultation');
  });

  it('does not create a local backup without explicit opt-in', async () => {
    const { edit, leave } = await setup(false);
    edit('Sin respaldo');
    const event = new Event('beforeunload', { cancelable: true });
    act(() => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(leave()).toBe(true);
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBeNull();
  });
});
