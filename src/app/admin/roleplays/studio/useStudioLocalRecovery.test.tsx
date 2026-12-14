import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openStudioRecovery, STUDIO_RECOVERY_KEY } from '@/lib/roleplay-studio/recovery';
import { useStudioLocalRecovery } from './useStudioLocalRecovery';
import type { StudioIntervention } from './StudioInterventionCard';

const fingerprint = 'ab'.repeat(32);
vi.mock('@/lib/roleplay-studio/long-media', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/roleplay-studio/long-media')>(),
  fingerprintLocalMedia: vi.fn(async () => 'ab'.repeat(32)),
}));

function setup() {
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
    useStudioLocalRecovery({ ...options, segments }), { initialProps: { segments: [turn] } });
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
