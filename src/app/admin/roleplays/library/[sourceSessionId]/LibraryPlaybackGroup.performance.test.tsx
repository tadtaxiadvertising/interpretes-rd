// @vitest-environment jsdom
import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LibraryPlaybackGroup, { LibraryScenarioVisibility, LibraryScenarioReviewCheck } from './LibraryPlaybackGroup';

const scenarios = Array.from({length:60}, (_,index) => ({
  title: 'Scenario ' + (index + 1), available:true, reviewCount:index % 3 === 0 ? 1 : 0,
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function mountReview() {
  const cardCommit = vi.fn();
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  const view = render(<LibraryPlaybackGroup scenarios={scenarios}>
    <Profiler id="scenario-cards" onRender={cardCommit}>
      {scenarios.map((scenario,index) => <LibraryScenarioVisibility key={index} index={index}>
        <article aria-label={scenario.title} id={'library-scenario-' + (index+1)} tabIndex={-1}>
          <audio data-scenario-index={index} preload="none" aria-label={'Audio ' + index}/>
          <LibraryScenarioReviewCheck index={index} available/>
        </article>
      </LibraryScenarioVisibility>)}
    </Profiler>
  </LibraryPlaybackGroup>);
  const audio = (index: number) => screen.getByLabelText('Audio ' + index) as HTMLAudioElement;
  return { ...view, audio, cardCommit, fetchMock, play, load };
}

function installClock(audio: HTMLAudioElement, duration = 180) {
  let position = 0;
  const write = vi.fn((next: number) => { position = next; });
  Object.defineProperty(audio, 'duration', { configurable:true, value:duration });
  Object.defineProperty(audio, 'currentTime', { configurable:true, get:() => position, set:write });
  return { write, tick: (next:number) => { position = next; fireEvent.timeUpdate(audio); } };
}

describe('library preview resource budgets (simulated media, no external network)', () => {
  it('keeps one hundred selected-media updates out of the sixty-card subtree', () => {
    const { audio, cardCommit, fetchMock, play, load } = mountReview();
    const clock = installClock(audio(0));
    fireEvent.loadedMetadata(audio(0));
    const baseline = cardCommit.mock.calls.length;
    expect(baseline).toBeGreaterThan(0);
    for (let tick = 1; tick <= 100; tick++) clock.tick(tick);
    const slider = screen.getByRole('slider',{name:'Posición de reproducción'}) as HTMLInputElement;
    expect(slider.value).toBe('100');
    expect(cardCommit.mock.calls.length - baseline).toBe(0);
    expect(clock.write).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it('commits one seek for fifty drag updates without starting or loading media', () => {
    const { audio, cardCommit, fetchMock, play, load } = mountReview();
    const clock = installClock(audio(0));
    fireEvent.loadedMetadata(audio(0));
    const slider = screen.getByRole('slider',{name:'Posición de reproducción'}) as HTMLInputElement;
    const pointer = (type:string) => fireEvent(slider,Object.assign(new Event(type,{bubbles:true}),{pointerId:7,button:0,isPrimary:true}));
    const baseline = cardCommit.mock.calls.length;
    pointer('pointerdown');
    for (let value = 1; value <= 50; value++) fireEvent.change(slider,{target:{value:String(value)}});
    expect(slider.value).toBe('50');
    expect(clock.write).not.toHaveBeenCalled();
    pointer('pointerup');
    expect(clock.write).toHaveBeenCalledTimes(1);
    expect(clock.write).toHaveBeenCalledWith(50);
    expect(cardCommit.mock.calls.length - baseline).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it('unsubscribes inactive media and removes selected listeners when review unmounts', () => {
    const add = vi.spyOn(HTMLMediaElement.prototype,'addEventListener');
    const remove = vi.spyOn(HTMLMediaElement.prototype,'removeEventListener');
    const { audio, unmount, fetchMock, play, load } = mountReview();
    const first = audio(0);
    const second = audio(1);
    const firstClock = installClock(first);
    const secondClock = installClock(second);
    fireEvent.loadedMetadata(first);
    const firstListeners = add.mock.calls.flatMap((args,index) =>
      add.mock.contexts[index] === first && args[0] === 'timeupdate' ? [args[1]] : []);
    expect(firstListeners.length).toBeGreaterThan(0);
    // React also installs a native media-event listener on every player.
    // Count only the explicit subscription removed by the timeline.
    const addedBeforeSwitch = add.mock.calls.length;
    const removedBeforeSwitch = remove.mock.calls.length;
    fireEvent.click(screen.getByRole('button',{name:'Escenario siguiente'}));
    const secondListeners = add.mock.calls.flatMap((args,index) =>
      index >= addedBeforeSwitch && add.mock.contexts[index] === second && args[0] === 'timeupdate' ? [args[1]] : []);
    const firstRemoved = remove.mock.calls.flatMap((args,index) =>
      index >= removedBeforeSwitch && remove.mock.contexts[index] === first && args[0] === 'timeupdate' ? [args[1]] : []);
    expect(secondListeners).toHaveLength(1);
    expect(firstRemoved).toHaveLength(1);
    expect(firstListeners).toContain(firstRemoved[0]);
    act(() => { firstClock.tick(45); secondClock.tick(12); });
    expect((screen.getByRole('slider',{name:'Posición de reproducción'}) as HTMLInputElement).value).toBe('12');
    unmount();
    expect(remove.mock.calls.some((args,index) => remove.mock.contexts[index] === second && args[0] === 'timeupdate' && args[1] === secondListeners[0])).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });
});
