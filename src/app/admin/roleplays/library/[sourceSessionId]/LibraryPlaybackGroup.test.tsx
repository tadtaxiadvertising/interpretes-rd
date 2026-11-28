// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LibraryPlaybackGroup from './LibraryPlaybackGroup';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function mockAudio(label: string) {
  const audio = screen.getByLabelText(label) as HTMLAudioElement;
  let paused = true;
  Object.defineProperty(audio, 'paused', { configurable: true, get: () => paused });
  const pause = vi.spyOn(audio, 'pause').mockImplementation(() => { paused = true; });
  const play = vi.spyOn(audio, 'play').mockImplementation(async () => {
    paused = false;
    fireEvent.play(audio);
  });
  return { audio, pause, play };
}

describe('library preview playback', () => {
  it('pauses only another playing scenario, without seeking or starting unrelated media', async () => {
    render(<>
      <audio aria-label="Outside"/>
      <LibraryPlaybackGroup>
        <audio aria-label="First" controls preload="none"/>
        <audio aria-label="Second" controls preload="none"/>
        <audio aria-label="Third" controls preload="none"/>
      </LibraryPlaybackGroup>
    </>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    const third = mockAudio('Third');
    const outside = mockAudio('Outside');
    await outside.play();
    await first.play();
    first.audio.currentTime = 12;
    await second.play();
    expect(first.pause).toHaveBeenCalledOnce();
    expect(first.audio.currentTime).toBe(12);
    expect(second.pause).not.toHaveBeenCalled();
    expect(third.pause).not.toHaveBeenCalled();
    expect(third.play).not.toHaveBeenCalled();
    expect(outside.pause).not.toHaveBeenCalled();
    await first.play();
    expect(second.pause).toHaveBeenCalledOnce();
    expect(first.audio.currentTime).toBe(12);
  });

  it('pauses active playback on unmount and leaves idle controls untouched', async () => {
    const { unmount } = render(<LibraryPlaybackGroup>
      <audio aria-label="First"/>
      <audio aria-label="Second"/>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    await first.play();
    unmount();
    expect(first.pause).toHaveBeenCalledOnce();
    expect(second.pause).not.toHaveBeenCalled();
    expect(second.play).not.toHaveBeenCalled();
  });
});
