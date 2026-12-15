import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openStudioRecovery, STUDIO_RECOVERY_KEY } from '@/lib/roleplay-studio/recovery';
import { useStudioLocalRecovery } from './useStudioLocalRecovery';
import { commitRecoverySnapshot } from '@/lib/roleplay-studio/recovery-storage';
import type { StudioIntervention } from './StudioInterventionCard';

const fingerprint = 'ab'.repeat(32);
vi.mock('@/lib/roleplay-studio/long-media', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/roleplay-studio/long-media')>(),
  fingerprintLocalMedia: vi.fn(async () => 'ab'.repeat(32)),
}));

function setup(overrides: Partial<Parameters<typeof useStudioLocalRecovery>[0]> = {}) {
  const audio = new File(['audio'], 'source.mp3', { type: 'audio/mpeg' });
  const turn: StudioIntervention = {
    id: 'one', title: 'Original', start: 0, end: 2, scriptPrompt: '',
    responseLimit: 120, speakerRole: 'doctor', language: 'en',
  };
  const options = {
    audio, duration: 10, excludedTurns: [], confirmedIds: new Set<string>(),
    workspaceTurnId: turn.id, activeProductionKeys: null,
    activeAudioFile: { current: audio }, editorRevision: { current: 0 }, editorialMetadataRevision: { current: 0 },
    player: { current: null }, disabled: false, hasActiveEditorWork: true,
    onRestore: vi.fn(),
  };
  const hook = renderHook(({ segments }: { segments: StudioIntervention[] }) =>
    useStudioLocalRecovery({ ...options, ...overrides, segments }), { initialProps: { segments: [turn] } });
  const read = () => openStudioRecovery(localStorage.getItem(STUDIO_RECOVERY_KEY)!, audio.size, fingerprint, 10);
  return { ...hook, turn, read };
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
});

describe('isolated guarded recovery writer', () => {
  it('flushes the latest un-debounced edit before releasing on pagehide', async () => {
    let active = true;
    const commitSnapshot = vi.fn((expected: string | null, replacement: string | null) => {
      if (!active) throw new Error('Released');
      return commitRecoverySnapshot(expected, replacement);
    });
    const afterPageHide = vi.fn(() => { active = false; });
    const { result, rerender, turn, read } = setup({ commitSnapshot, afterPageHide });
    await act(async () => { await result.current.startRecovery(false); });
    act(() => { vi.advanceTimersByTime(650); });
    rerender({ segments: [{ ...turn, title: 'Final edit before exit' }] });
    expect(read().segments[0].title).toBe('Original');
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(read().segments[0].title).toBe('Final edit before exit');
    expect(afterPageHide).toHaveBeenCalledTimes(1);
    expect(commitSnapshot.mock.invocationCallOrder[1]).toBeLessThan(afterPageHide.mock.invocationCallOrder[0]);
    rerender({ segments: [{ ...turn, title: 'Stale writer' }] });
    act(() => { vi.advanceTimersByTime(650); });
    expect(read().segments[0].title).toBe('Final edit before exit');
    expect(result.current.recoveryEnabled).toBe(false);
    expect(result.current.canResumeRecovery).toBe(true);
    expect(result.current.recoveryStatus).toContain('Guardado pausado al salir');
    expect(commitSnapshot).toHaveBeenCalledTimes(2);
    act(() => { window.dispatchEvent(new Event('pageshow')); });
    expect(result.current.recoveryEnabled).toBe(false);
    active = true;
    act(() => { result.current.resumeRecovery(); });
    act(() => { vi.advanceTimersByTime(650); });
    expect(read().segments[0].title).toBe('Stale writer');
  });

  it('still releases on pagehide if the protected writer fails', async () => {
    const commitSnapshot = vi.fn(commitRecoverySnapshot);
    const afterPageHide = vi.fn();
    const { result, rerender, turn, read } = setup({ commitSnapshot, afterPageHide });
    await act(async () => { await result.current.startRecovery(false); });
    act(() => { vi.advanceTimersByTime(650); });
    rerender({ segments: [{ ...turn, title: 'Uncommitted edit' }] });
    commitSnapshot.mockImplementation(() => { throw new Error('Storage unavailable'); });
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(afterPageHide).toHaveBeenCalledTimes(1);
    expect(read().segments[0].title).toBe('Original');
    expect(result.current.recoveryStatus).toContain('Cambios sin respaldar');
  });
});

describe('leased document lifecycle', () => {
  it('cancels pending verification before releasing an unactivated reservation', async () => {
    const afterPageHide = vi.fn();
    const { result } = setup({ afterPageHide });
    await act(async () => {
      const pending = result.current.startRecovery(false);
      window.dispatchEvent(new Event('pagehide'));
      await pending;
    });
    expect(afterPageHide).toHaveBeenCalledTimes(1);
    expect(result.current.recoveryEnabled).toBe(false);
    expect(result.current.recoveryVerifying).toBe(false);
    expect(result.current.recoveryStatus).toContain('Verificación cancelada');
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBeNull();
  });
});

describe('Audio Studio recovery pause', () => {
  it('flushes the latest edit immediately and stops subsequent writes', async () => {
    const { result, rerender, turn, read } = setup();
    await act(async () => { await result.current.startRecovery(false); });
    act(() => { vi.advanceTimersByTime(650); });
    expect(read().segments[0].title).toBe('Original');
    rerender({ segments: [{ ...turn, title: 'Updated' }] });
    act(() => { result.current.pauseRecovery(); });
    expect(result.current.recoveryEnabled).toBe(false);
    expect(result.current.recoveryStatus).toContain('respaldo actualizado');
    expect(read().segments[0].title).toBe('Updated');
    rerender({ segments: [{ ...turn, title: 'After pause' }] });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(read().segments[0].title).toBe('Updated');
  });

  it('resumes the paused writer without restoring or discarding current edits', async () => {
    const { result, rerender, turn, read } = setup();
    await act(async () => { await result.current.startRecovery(false); });
    act(() => { vi.advanceTimersByTime(650); result.current.pauseRecovery(); });
    rerender({ segments: [{ ...turn, title: 'Edited while paused' }] });
    expect(result.current.canResumeRecovery).toBe(true);
    expect(read().segments[0].title).toBe('Original');
    act(() => result.current.resumeRecovery());
    expect(result.current.recoveryEnabled).toBe(true);
    act(() => { vi.advanceTimersByTime(650); });
    expect(read().segments[0].title).toBe('Edited while paused');
  });

  it('refuses to resume over another tab snapshot', async () => {
    const { result, rerender, turn } = setup();
    await act(async () => { await result.current.startRecovery(false); });
    act(() => { vi.advanceTimersByTime(650); result.current.pauseRecovery(); });
    rerender({ segments: [{ ...turn, title: 'Current edit' }] });
    localStorage.setItem(STUDIO_RECOVERY_KEY,'another-tab');
    act(() => result.current.resumeRecovery());
    expect(result.current.recoveryEnabled).toBe(false);
    expect(result.current.canResumeRecovery).toBe(false);
    expect(result.current.recoveryStatus).toContain('el respaldo cambió');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe('another-tab');
  });

  it('warns if the final write fails and keeps the last valid backup', async () => {
    const { result, rerender, turn, read } = setup();
    await act(async () => { await result.current.startRecovery(false); });
    act(() => { vi.advanceTimersByTime(650); });
    rerender({ segments: [{ ...turn, title: 'Updated' }] });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    act(() => { result.current.pauseRecovery(); });
    expect(result.current.recoveryEnabled).toBe(false);
    expect(result.current.recoveryStatus).toContain('pueden no estar respaldados');
    expect(read().segments[0].title).toBe('Original');
  });

  it('rejects a competing write between the initial check and final commit', async () => {
    const { result, rerender, turn } = setup();
    await act(async () => { await result.current.startRecovery(false); });
    act(() => { vi.advanceTimersByTime(650); });
    rerender({ segments: [{ ...turn, title: 'Current edit' }] });
    const originalGet = Storage.prototype.getItem;
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(function (this: Storage, key: string) {
      const previous = originalGet.call(this, key);
      this.setItem(STUDIO_RECOVERY_KEY, 'competing snapshot');
      return previous;
    });
    let saved: string | undefined;
    act(() => { saved = result.current.flushRecovery.current?.(); });
    expect(saved).toBeUndefined();
    expect(get).toHaveBeenCalledTimes(2);
    expect(originalGet.call(localStorage, STUDIO_RECOVERY_KEY)).toBe('competing snapshot');
    expect(result.current.recoveryEnabled).toBe(false);
    expect(result.current.recoveryStatus).toContain('otra pestaña');
  });

  it('does not overwrite a backup modified by another tab', async () => {
    const { result, rerender, turn } = setup();
    await act(async () => { await result.current.startRecovery(false); });
    act(() => { vi.advanceTimersByTime(650); });
    rerender({ segments: [{ ...turn, title: 'Updated' }] });
    localStorage.setItem(STUDIO_RECOVERY_KEY, 'another-tab');
    act(() => { result.current.pauseRecovery(); });
    expect(result.current.recoveryEnabled).toBe(false);
    expect(result.current.recoveryStatus).toContain('pueden no estar respaldados');
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe('another-tab');
  });
});
