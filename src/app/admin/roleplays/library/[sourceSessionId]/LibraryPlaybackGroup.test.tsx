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

  it('jumps explicitly to the selected scenario without playback and counts distinct ended events', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true}, {title:'Second',available:true}, {title:'Missing',available:false},
    ]}>
      <article id="library-scenario-1" tabIndex={-1}><audio data-scenario-index="0" aria-label="First"/></article>
      <article id="library-scenario-2" tabIndex={-1} aria-label="Second scenario"><audio data-scenario-index="1" aria-label="Second"/></article>
      <article id="library-scenario-3" tabIndex={-1}>Missing</article>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    const article = screen.getByRole('article', {name:'Second scenario'});
    const scroll = vi.fn();
    Object.defineProperty(article, 'scrollIntoView', { configurable:true, value:scroll });
    expect(screen.getByRole('status').textContent).toContain('0 de 2');
    fireEvent.change(screen.getByLabelText('Ir a escenario'), {target:{value:'1'}});
    fireEvent.click(screen.getByRole('button',{name:'Ir',exact:true}));
    expect(document.activeElement).toBe(article);
    expect(scroll).toHaveBeenCalledOnce();
    expect(first.play).not.toHaveBeenCalled();
    expect(second.play).not.toHaveBeenCalled();
    await first.play();
    expect(screen.getByRole('status').textContent).toContain('0 de 2');
    fireEvent.ended(first.audio);
    fireEvent.ended(first.audio);
    expect(screen.getByRole('status').textContent).toContain('1 de 2');
    expect(screen.getByRole('option',{name:'1. First — Llegó al final'})).toBeTruthy();
    fireEvent.ended(second.audio);
    expect(screen.getByRole('status').textContent).toContain('2 de 2');
    expect(screen.getByRole('status').textContent).toContain('1 sin audio disponible');
  });

  it('jumps to the first advisory metadata finding without playing or certifying review', () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true,reviewCount:0}, {title:'Second',available:true,reviewCount:2},
    ]}>
      <article id="library-scenario-1" tabIndex={-1}><audio aria-label="First"/></article>
      <article id="library-scenario-2" tabIndex={-1} aria-label="Second scenario"><audio aria-label="Second"/></article>
    </LibraryPlaybackGroup>);
    const second = mockAudio('Second');
    const article = screen.getByRole('article',{name:'Second scenario'});
    Object.defineProperty(article,'scrollIntoView',{configurable:true,value:vi.fn()});
    expect(screen.getByText('1 de 2 escenarios con avisos editoriales. Son orientativos, no bloquean la asignación.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Ver primer aviso'}));
    expect(document.activeElement).toBe(article);
    expect((screen.getByLabelText('Ir a escenario') as HTMLSelectElement).value).toBe('1');
    expect(second.play).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('0 de 2');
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
