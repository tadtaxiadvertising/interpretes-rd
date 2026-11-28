// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyntheticEvent } from 'react';
import { useStudioPlayback } from './useStudioPlayback';

function mediaClock() {
  const element = document.createElement('audio');
  let paused = true;
  Object.defineProperty(element, 'paused', { configurable: true, get: () => paused });
  const play = vi.spyOn(element, 'play').mockImplementation(async () => { paused = false; });
  const pause = vi.spyOn(element, 'pause').mockImplementation(() => { paused = true; });
  const event = { currentTarget: element } as SyntheticEvent<HTMLMediaElement>;
  return { element, play, pause, event };
}

describe('Audio Studio preview lifecycle', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { cleanup(); vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it('switches between original, adjusted and removed previews without an obsolete cutoff', () => {
    const media = mediaClock();
    const { result } = renderHook(() => useStudioPlayback(10, vi.fn(), vi.fn()));
    act(() => result.current.attachPlayer(media.element));
    act(() => result.current.previewSubtitleCue({ start: 1, end: 3.25 }, 0));
    expect(result.current.previewingId).toBe('subtitle-0');
    act(() => result.current.previewSubtitleCue({ start: 1, end: 3 }, 0, true));
    expect(result.current.previewingId).toBe('subtitle-trim-0');
    act(() => result.current.previewSubtitleCue({ start: 3, end: 3.25 }, 0, 'removed'));
    expect(result.current.previewingId).toBe('subtitle-removed-0');
    expect(media.element.currentTime).toBe(3);
    expect(vi.getTimerCount()).toBe(1);
    act(() => { media.element.currentTime = 3.1; vi.advanceTimersByTime(150); });
    expect(media.pause).not.toHaveBeenCalled();
    act(() => { media.element.currentTime = 3.25; vi.advanceTimersByTime(100); });
    expect(media.pause).toHaveBeenCalledTimes(1);
    expect(result.current.previewingId).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores a late timeupdate and pause event from a replaced media element', () => {
    const old = mediaClock(), next = mediaClock();
    const { result, unmount } = renderHook(() => useStudioPlayback(10, vi.fn(), vi.fn()));
    act(() => {
      result.current.attachPlayer(old.element);
      result.current.previewSubtitleCue({ start: 1, end: 2 }, 0);
    });
    act(() => {
      result.current.attachPlayer(next.element);
      result.current.previewSubtitleCue({ start: 4, end: 5 }, 1);
    });
    act(() => {
      old.element.currentTime = 9;
      old.element.pause();
      result.current.mediaHandlers.onTimeUpdate(old.event);
      result.current.mediaHandlers.onPause(old.event);
    });
    expect(result.current.previewingId).toBe('subtitle-1');
    expect(next.pause).not.toHaveBeenCalled();
    expect(result.current.playhead).toBe(4);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels the monitor when the administrator seeks manually', () => {
    const media = mediaClock();
    const { result } = renderHook(() => useStudioPlayback(10, vi.fn(), vi.fn()));
    act(() => result.current.attachPlayer(media.element));
    act(() => result.current.previewSubtitleCue({ start: 1, end: 2 }, 0));
    act(() => result.current.seekAudio(8));
    act(() => vi.advanceTimersByTime(200));
    expect(media.element.currentTime).toBe(8);
    expect(media.pause).not.toHaveBeenCalled();
    expect(result.current.previewingId).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
