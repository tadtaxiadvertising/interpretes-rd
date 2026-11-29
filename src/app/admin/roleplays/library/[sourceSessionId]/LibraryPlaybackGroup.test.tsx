// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LibraryPlaybackGroup, { LibraryScenarioReviewCheck, LibraryScenarioVisibility } from './LibraryPlaybackGroup';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function openListeningSettings() {
  const button = screen.getByRole('button',{name:/Configuración de escucha/});
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
}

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

  it('tracks only explicit reversible review checks, skips unavailable audio and wraps pending navigation', () => {
    const { unmount } = render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},{title:'Missing',available:false},
    ]}>
      <article id="library-scenario-1" tabIndex={-1} aria-label="First scenario">
        <audio data-scenario-index="0" aria-label="First"/>
        <LibraryScenarioReviewCheck index={0} available/>
      </article>
      <article id="library-scenario-2" tabIndex={-1} aria-label="Second scenario">
        <audio data-scenario-index="1" aria-label="Second"/>
        <LibraryScenarioReviewCheck index={1} available/>
      </article>
      <article id="library-scenario-3" tabIndex={-1}><LibraryScenarioReviewCheck index={2} available={false}/></article>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    const checks = screen.getAllByRole('checkbox') as HTMLInputElement[];
    const next = screen.getByRole('button',{name:'Siguiente comprobación pendiente'}) as HTMLButtonElement;
    for (const name of ['First scenario','Second scenario']) {
      Object.defineProperty(screen.getByRole('article',{name}),'scrollIntoView',{configurable:true,value:vi.fn()});
    }
    fireEvent.ended(first.audio);
    expect(checks[0].checked).toBe(false);
    expect(screen.getByText('0 de 3 escenarios con comprobación editorial manual.')).toBeTruthy();
    expect(checks[2].disabled).toBe(true);
    fireEvent.click(checks[0]);
    expect(checks[0].checked).toBe(true);
    expect(screen.getByText('1 de 3 escenarios con comprobación editorial manual.')).toBeTruthy();
    fireEvent.click(next);
    expect(document.activeElement).toBe(screen.getByRole('article',{name:'Second scenario'}));
    expect(second.play).not.toHaveBeenCalled();
    fireEvent.click(checks[1]);
    expect(next.disabled).toBe(true);
    expect(screen.getByText('2 de 3 escenarios con comprobación editorial manual.')).toBeTruthy();
    fireEvent.click(checks[0]);
    expect(next.disabled).toBe(false);
    fireEvent.click(next);
    expect(document.activeElement).toBe(screen.getByRole('article',{name:'First scenario'}));
    expect(screen.getByRole('status').textContent).toContain('1 de 2');
    expect(first.play).not.toHaveBeenCalled();
    unmount();
    render(<LibraryPlaybackGroup scenarios={[{title:'First',available:true}]}><LibraryScenarioReviewCheck index={0} available/></LibraryPlaybackGroup>);
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  });

  it('checks directly from each card and advances to the next pending scenario without autoplay', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Missing',available:false},{title:'Last',available:true},
    ]}>
      <article id="library-scenario-1" tabIndex={-1} aria-label="First scenario">
        <audio data-scenario-index="0" aria-label="First"/>
        <LibraryScenarioReviewCheck index={0} available/>
      </article>
      <article id="library-scenario-2" tabIndex={-1}><LibraryScenarioReviewCheck index={1} available={false}/></article>
      <article id="library-scenario-3" tabIndex={-1} aria-label="Last scenario">
        <audio data-scenario-index="2" aria-label="Last"/>
        <LibraryScenarioReviewCheck index={2} available/>
      </article>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const last = mockAudio('Last');
    const firstArticle = screen.getByRole('article',{name:'First scenario'});
    const lastArticle = screen.getByRole('article',{name:'Last scenario'});
    const summary = screen.getByRole('navigation',{name:'Navegación de escenarios'});
    for (const element of [firstArticle,lastArticle,summary]) {
      Object.defineProperty(element,'scrollIntoView',{configurable:true,value:vi.fn()});
    }
    const checks = screen.getAllByRole('checkbox') as HTMLInputElement[];
    const actions = screen.getAllByRole('button',{name:'Comprobar y continuar'});
    expect(actions).toHaveLength(2);
    await first.play();
    first.audio.currentTime = 7;
    fireEvent.click(actions[0]);
    expect(checks[0].checked).toBe(true);
    expect(first.pause).toHaveBeenCalledOnce();
    expect(first.audio.currentTime).toBe(7);
    expect(document.activeElement).toBe(lastArticle);
    expect(last.play).not.toHaveBeenCalled();
    expect(checks[1].checked).toBe(false);
    fireEvent.click(actions[1]);
    expect(checks[2].checked).toBe(true);
    expect(document.activeElement).toBe(summary);
    expect(screen.getByText('2 de 3 escenarios con comprobación editorial manual.')).toBeTruthy();
    expect(screen.queryByText(/Todos los escenarios están marcados manualmente/)).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('0 de 2');
    fireEvent.click(checks[0]);
    const continueButton = screen.getByRole('button',{name:'Continuar revisión'});
    fireEvent.click(continueButton);
    expect(document.activeElement).toBe(firstArticle);
    expect(checks[0].checked).toBe(false);
    expect(last.play).not.toHaveBeenCalled();
  });

  it('reports all manually marked scenarios without asserting assignment authorization', () => {
    render(<LibraryPlaybackGroup scenarios={[{title:'Only',available:true}]}>
      <LibraryScenarioReviewCheck index={0} available/>
    </LibraryPlaybackGroup>);
    const summary = screen.getByRole('navigation',{name:'Navegación de escenarios'});
    Object.defineProperty(summary,'scrollIntoView',{configurable:true,value:vi.fn()});
    fireEvent.click(screen.getByRole('button',{name:'Comprobar y continuar'}));
    expect(screen.getByText('Todos los escenarios están marcados manualmente. La asignación conserva sus validaciones independientes.')).toBeTruthy();
    expect(document.activeElement).toBe(summary);
    expect(screen.getByRole('status').textContent).toContain('0 de 1');
  });

  it('invalidates a failed audio review, skips it and requires explicit rechecking after recovery', () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},
    ]}>
      <article id="library-scenario-1" tabIndex={-1} aria-label="First scenario">
        <audio data-scenario-index="0" aria-label="First"/>
        <LibraryScenarioReviewCheck index={0} available/>
      </article>
      <article id="library-scenario-2" tabIndex={-1} aria-label="Second scenario">
        <audio data-scenario-index="1" aria-label="Second"/>
        <LibraryScenarioReviewCheck index={1} available/>
      </article>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    const load = vi.spyOn(first.audio, 'load').mockImplementation(() => {});
    const checks = screen.getAllByRole('checkbox') as HTMLInputElement[];
    for (const name of ['First scenario','Second scenario']) {
      Object.defineProperty(screen.getByRole('article',{name}),'scrollIntoView',{configurable:true,value:vi.fn()});
    }
    fireEvent.ended(first.audio);
    fireEvent.click(checks[0]);
    expect(checks[0].checked).toBe(true);
    fireEvent.error(first.audio);
    expect(checks[0].disabled).toBe(true);
    expect(checks[0].checked).toBe(false);
    expect(checks[1].disabled).toBe(false);
    expect(screen.getByRole('status').textContent).toContain('0 de 1');
    expect(screen.getByText('0 de 2 escenarios con comprobación editorial manual.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Ver primer audio con error'}));
    expect(document.activeElement).toBe(screen.getByRole('article',{name:'First scenario'}));
    fireEvent.click(screen.getByRole('button',{name:'Siguiente comprobación pendiente'}));
    expect(document.activeElement).toBe(screen.getByRole('article',{name:'Second scenario'}));
    fireEvent.click(screen.getByRole('button',{name:'Reintentar carga del audio'}));
    expect(load).toHaveBeenCalledOnce();
    expect(checks[0].disabled).toBe(true);
    fireEvent.canPlay(first.audio);
    expect(checks[0].disabled).toBe(false);
    expect(checks[0].checked).toBe(false);
    expect(screen.getByRole('status').textContent).toContain('0 de 2');
    expect(screen.queryByRole('button',{name:'Reintentar carga del audio'})).toBeNull();
    expect(first.play).not.toHaveBeenCalled();
    expect(second.play).not.toHaveBeenCalled();
    fireEvent.click(checks[0]);
    expect(checks[0].checked).toBe(true);
  });

  it('renews only the failed URL without discarding another manual check', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ success:true, data:{ audioUrl:'https://storage.invalid/renewed' } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<LibraryPlaybackGroup renewal={{sourceSessionId:'session-123',fingerprint:'a'.repeat(64)}} scenarios={[
      {title:'First',available:true},{title:'Second',available:true},
    ]}>
      <article id="library-scenario-1" tabIndex={-1}>
        <audio src="https://storage.invalid/old-first" data-scenario-index="0" aria-label="First"/>
        <LibraryScenarioReviewCheck index={0} available/>
      </article>
      <article id="library-scenario-2" tabIndex={-1}>
        <audio src="https://storage.invalid/old-second" data-scenario-index="1" aria-label="Second"/>
        <LibraryScenarioReviewCheck index={1} available/>
      </article>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    const load = vi.spyOn(first.audio,'load').mockImplementation(() => {});
    const secondLoad = vi.spyOn(second.audio,'load').mockImplementation(() => {});
    const checks = screen.getAllByRole('checkbox') as HTMLInputElement[];
    fireEvent.click(checks[0]);
    fireEvent.click(checks[1]);
    fireEvent.error(first.audio);
    fireEvent.click(screen.getByRole('button',{name:'Renovar enlace de audio'}));
    await waitFor(() => expect(first.audio.src).toBe('https://storage.invalid/renewed'));
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({sourceSessionId:'session-123',fingerprint:'a'.repeat(64),index:0});
    expect(load).toHaveBeenCalledOnce();
    expect(secondLoad).not.toHaveBeenCalled();
    expect(second.audio.src).toBe('https://storage.invalid/old-second');
    expect(checks[1].checked).toBe(true);
    expect(checks[0].disabled).toBe(true);
    fireEvent.canPlay(first.audio);
    expect(checks[0].disabled).toBe(false);
    expect(checks[0].checked).toBe(false);
    expect(checks[1].checked).toBe(true);
    expect(first.play).not.toHaveBeenCalled();
    expect(second.play).not.toHaveBeenCalled();
  });

  it('bounds renewal requests, releases a slot on timeout and ignores a stale response', async () => {
    vi.useFakeTimers();
    try {
      const requests: Array<{signal: AbortSignal; resolve: (response: unknown) => void}> = [];
      const fetchMock = vi.fn((_url: string, options: RequestInit) => new Promise(resolve => {
        requests.push({signal: options.signal as AbortSignal, resolve});
      }));
      vi.stubGlobal('fetch', fetchMock);
      const {unmount} = render(<LibraryPlaybackGroup renewal={{sourceSessionId:'session-123',fingerprint:'a'.repeat(64)}} scenarios={Array.from({length:5},(_,index) => ({title:'Scenario '+index,available:true}))}>
        {Array.from({length:5},(_,index) => <article key={index} aria-label={'Card '+index} id={'library-scenario-'+(index+1)}>
          <audio data-scenario-index={index} aria-label={'Audio '+index} src={'https://storage.invalid/old-'+index}/>
          <LibraryScenarioReviewCheck index={index} available/>
        </article>)}
      </LibraryPlaybackGroup>);
      const audios = Array.from({length:5},(_,index) => mockAudio('Audio '+index).audio);
      const load = vi.spyOn(audios[0],'load').mockImplementation(() => {});
      const renewButton = (index: number) => within(screen.getByRole('article',{name:'Card '+index})).getByRole('button',{name:/Renovar enlace de audio|Renovando enlace/}) as HTMLButtonElement;
      audios.forEach(audio => fireEvent.error(audio));
      fireEvent.click(renewButton(0));
      fireEvent.click(renewButton(0));
      for (const index of [1,2,3]) fireEvent.click(renewButton(index));
      expect(renewButton(4).disabled).toBe(true);
      fireEvent.click(renewButton(4));
      expect(fetchMock).toHaveBeenCalledTimes(4);
      await act(async () => { vi.advanceTimersByTime(15000); });
      expect(requests.every(request => request.signal.aborted)).toBe(true);
      expect(renewButton(4).disabled).toBe(false);
      expect(within(screen.getByRole('article',{name:'Card 0'})).getByText('La renovación tardó demasiado. Inténtalo de nuevo.')).toBeTruthy();
      fireEvent.click(renewButton(0));
      expect(fetchMock).toHaveBeenCalledTimes(5);
      await act(async () => { requests[0].resolve({ok:true,json:async () => ({success:true,data:{audioUrl:'https://storage.invalid/stale'}})}); });
      expect(audios[0].src).toBe('https://storage.invalid/old-0');
      expect(load).not.toHaveBeenCalled();
      expect(renewButton(0).disabled).toBe(true);
      unmount();
      expect(requests[4].signal.aborted).toBe(true);
      await act(async () => { requests[4].resolve({ok:true,json:async () => ({success:true,data:{audioUrl:'https://storage.invalid/late'}})}); });
      expect(load).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('only advances with explicit opt-in, stops at the end and never marks review', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},
    ]}>
      <audio data-scenario-index="0" aria-label="First"/>
      <LibraryScenarioReviewCheck index={0} available/>
      <audio data-scenario-index="1" aria-label="Second"/>
      <LibraryScenarioReviewCheck index={1} available/>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    await first.play();
    fireEvent.ended(first.audio);
    expect(second.play).not.toHaveBeenCalled();
    openListeningSettings();
    fireEvent.click(screen.getByRole('button',{name:/Escuchar escenarios consecutivamente/}));
    expect(second.play).not.toHaveBeenCalled();
    await first.play();
    fireEvent.ended(first.audio);
    expect(second.play).toHaveBeenCalledOnce();
    fireEvent.ended(first.audio);
    expect(second.play).toHaveBeenCalledOnce();
    fireEvent.ended(second.audio);
    expect(first.play).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Fin de la escucha consecutiva.')).toBeTruthy();
    expect(screen.getAllByRole('checkbox').every(input => !(input as HTMLInputElement).checked)).toBe(true);
  });

  it('does not skip unavailable audio or continue after explicit stop', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Missing',available:false},{title:'Third',available:true},
    ]}>
      <audio data-scenario-index="0" aria-label="First"/>
      <audio data-scenario-index="2" aria-label="Third"/>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const third = mockAudio('Third');
    openListeningSettings();
    fireEvent.click(screen.getByRole('button',{name:/Escuchar escenarios consecutivamente/}));
    await first.play();
    fireEvent.ended(first.audio);
    expect(third.play).not.toHaveBeenCalled();
    expect(screen.getByText('Escucha detenida: el siguiente escenario no tiene audio disponible.')).toBeTruthy();
    await first.play();
    fireEvent.click(screen.getByRole('button',{name:'Detener escucha consecutiva'}));
    expect(first.pause).toHaveBeenCalled();
    fireEvent.ended(first.audio);
    expect(third.play).not.toHaveBeenCalled();
    expect(screen.getByRole('button',{name:/Escuchar escenarios consecutivamente/}).getAttribute('aria-pressed')).toBe('false');
  });

  it('reports blocked playback without retrying automatically', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},
    ]}>
      <audio data-scenario-index="0" aria-label="First"/>
      <audio data-scenario-index="1" aria-label="Second"/>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    second.play.mockRejectedValueOnce(new Error('Autoplay denied'));
    openListeningSettings();
    fireEvent.click(screen.getByRole('button',{name:/Escuchar escenarios consecutivamente/}));
    await first.play();
    fireEvent.ended(first.audio);
    await waitFor(() => expect(screen.getByText('No se pudo iniciar el siguiente audio. Pulsa reproducir para continuar.')).toBeTruthy());
    expect(second.play).toHaveBeenCalledOnce();
  });

  it('sets a review-wide speed without seeking, playing or altering other media or checks', async () => {
    render(<>
      <audio aria-label="Outside"/>
      <LibraryPlaybackGroup scenarios={[
        {title:'First',available:true},{title:'Second',available:true},
      ]}>
        <audio data-scenario-index="0" aria-label="First"/>
        <LibraryScenarioReviewCheck index={0} available/>
        <audio data-scenario-index="1" aria-label="Second"/>
        <LibraryScenarioReviewCheck index={1} available/>
      </LibraryPlaybackGroup>
    </>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    const outside = mockAudio('Outside');
    openListeningSettings();
    const rate = screen.getByLabelText('Velocidad de reproducción') as HTMLSelectElement;
    const checks = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(rate.value).toBe('1');
    expect([...rate.options].map(option => option.value)).toEqual(['0.75','1','1.25','1.5','2']);
    fireEvent.click(checks[0]);
    first.audio.currentTime = 8;
    second.audio.currentTime = 3;
    fireEvent.change(rate,{target:{value:'1.5'}});
    expect(first.audio.playbackRate).toBe(1.5);
    expect(second.audio.defaultPlaybackRate).toBe(1.5);
    expect(first.audio.currentTime).toBe(8);
    expect(second.audio.currentTime).toBe(3);
    expect(outside.audio.playbackRate).toBe(1);
    expect(checks[0].checked).toBe(true);
    expect(first.play).not.toHaveBeenCalled();
    expect(second.play).not.toHaveBeenCalled();
    openListeningSettings();
    fireEvent.click(screen.getByRole('button',{name:/Escuchar escenarios consecutivamente/}));
    await first.play();
    second.audio.playbackRate = 1;
    fireEvent.ended(first.audio);
    expect(second.play).toHaveBeenCalledOnce();
    expect(second.audio.playbackRate).toBe(1.5);
    expect(checks[1].checked).toBe(false);
    first.audio.playbackRate = 1;
    fireEvent.loadedMetadata(first.audio);
    expect(first.audio.playbackRate).toBe(1.5);
    fireEvent.click(screen.getByRole('button',{name:'Restablecer 1×'}));
    expect(rate.value).toBe('1');
    expect(first.audio.playbackRate).toBe(1);
    expect(second.audio.playbackRate).toBe(1);
    expect(second.pause).not.toHaveBeenCalled();
    expect(checks[0].checked).toBe(true);
  });

  it('scopes shortcuts to the focused listening panel and never confirms review', async () => {
    render(<>
      <input aria-label="Outside text"/>
      <LibraryPlaybackGroup scenarios={[
        {title:'First',available:true},{title:'Second',available:true},{title:'Missing',available:false},
      ]}>
        <audio data-scenario-index="0" aria-label="First"/>
        <LibraryScenarioReviewCheck index={0} available/>
        <audio data-scenario-index="1" aria-label="Second"/>
        <LibraryScenarioReviewCheck index={1} available/>
      </LibraryPlaybackGroup>
    </>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    Object.defineProperty(first.audio,'duration',{configurable:true,value:12});
    first.audio.currentTime = 3;
    openListeningSettings();
    const panel = screen.getByRole('group',{name:'Atajos de escucha'});
    const select = screen.getByLabelText('Ir a escenario') as HTMLSelectElement;
    fireEvent.keyDown(screen.getByLabelText('Outside text'),{key:' '});
    fireEvent.keyDown(first.audio,{key:'ArrowRight'});
    expect(first.play).not.toHaveBeenCalled();
    expect(first.audio.currentTime).toBe(3);
    panel.focus();
    fireEvent.keyDown(panel,{key:'ArrowLeft'});
    expect(first.audio.currentTime).toBe(0);
    fireEvent.keyDown(panel,{key:'ArrowRight'});
    expect(first.audio.currentTime).toBe(5);
    fireEvent.keyDown(panel,{key:'ArrowRight',ctrlKey:true});
    expect(first.audio.currentTime).toBe(5);
    first.audio.currentTime = 10;
    fireEvent.keyDown(panel,{key:'ArrowRight'});
    expect(first.audio.currentTime).toBe(12);
    fireEvent.keyDown(panel,{key:' '});
    expect(first.play).toHaveBeenCalledOnce();
    fireEvent.keyDown(panel,{key:' '});
    expect(first.pause).toHaveBeenCalledOnce();
    fireEvent.keyDown(panel,{key:'ArrowDown'});
    expect(select.value).toBe('1');
    expect(second.play).not.toHaveBeenCalled();
    fireEvent.keyDown(panel,{key:' '});
    expect(second.play).toHaveBeenCalledOnce();
    fireEvent.keyDown(panel,{key:'ArrowDown'});
    expect(second.pause).toHaveBeenCalledOnce();
    expect(select.value).toBe('2');
    fireEvent.keyDown(panel,{key:' '});
    fireEvent.keyDown(panel,{key:'ArrowDown'});
    expect(select.value).toBe('2');
    expect(document.activeElement).toBe(panel);
    expect(screen.getAllByRole('checkbox').every(input => !(input as HTMLInputElement).checked)).toBe(true);
  });

  it('offers sticky touch controls synchronized with native playback and leaves editorial checks alone', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},{title:'Missing',available:false},
    ]}>
      <audio data-scenario-index="0" aria-label="First"/>
      <LibraryScenarioReviewCheck index={0} available/>
      <audio data-scenario-index="1" aria-label="Second"/>
      <LibraryScenarioReviewCheck index={1} available/>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    const bar = screen.getByRole('group',{name:'Controles rápidos de reproducción'});
    expect(bar.className).toContain('sticky');
    const previous = screen.getByRole('button',{name:'Escenario anterior'}) as HTMLButtonElement;
    const next = screen.getByRole('button',{name:'Escenario siguiente'}) as HTMLButtonElement;
    expect(previous.disabled).toBe(true);
    Object.defineProperty(first.audio,'duration',{configurable:true,value:12});
    first.audio.currentTime = 4;
    fireEvent.click(screen.getByRole('button',{name:'Retroceder 5 segundos'}));
    expect(first.audio.currentTime).toBe(0);
    fireEvent.click(screen.getByRole('button',{name:'Avanzar 5 segundos'}));
    expect(first.audio.currentTime).toBe(5);
    fireEvent.click(screen.getByRole('button',{name:'Reproducir escenario'}));
    expect(first.play).toHaveBeenCalledOnce();
    expect(screen.getByRole('button',{name:'Pausar escenario'})).toBeTruthy();
    fireEvent.click(next);
    expect(first.pause).toHaveBeenCalledOnce();
    expect(second.play).not.toHaveBeenCalled();
    expect(bar.textContent).toContain('Escenario 2 de 3');
    await second.play();
    expect(screen.getByRole('button',{name:'Pausar escenario'})).toBeTruthy();
    fireEvent.pause(second.audio);
    expect(screen.getByRole('button',{name:'Reproducir escenario'})).toBeTruthy();
    fireEvent.click(next);
    expect(next.disabled).toBe(true);
    expect((screen.getByRole('button',{name:'Reproducir escenario'}) as HTMLButtonElement).disabled).toBe(true);
    expect(bar.textContent).toContain('Audio no disponible');
    fireEvent.click(previous);
    expect(bar.textContent).toContain('Escenario 2 de 3');
    expect(screen.getAllByRole('checkbox').every(input => !(input as HTMLInputElement).checked)).toBe(true);
  });

  it('synchronizes the selected timeline, seeks without autoplay and resets for unavailable audio', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},{title:'Missing',available:false},
    ]}>
      <audio data-scenario-index="0" aria-label="First"/>
      <LibraryScenarioReviewCheck index={0} available/>
      <audio data-scenario-index="1" aria-label="Second"/>
      <LibraryScenarioReviewCheck index={1} available/>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    const slider = () => screen.getByRole('slider',{name:'Posición de reproducción'}) as HTMLInputElement;
    expect(slider().disabled).toBe(true);
    Object.defineProperty(first.audio,'duration',{configurable:true,value:90});
    Object.defineProperty(second.audio,'duration',{configurable:true,value:45});
    first.audio.currentTime = 12;
    fireEvent.loadedMetadata(first.audio);
    expect(slider().disabled).toBe(false);
    expect(slider().max).toBe('90');
    expect(slider().value).toBe('12');
    expect(screen.getByText('Restante −1:18')).toBeTruthy();
    first.audio.currentTime = 19;
    fireEvent.timeUpdate(first.audio);
    expect(slider().value).toBe('19');
    fireEvent.change(slider(),{target:{value:'35'}});
    expect(first.audio.currentTime).toBe(35);
    expect(first.play).not.toHaveBeenCalled();
    expect(second.audio.currentTime).toBe(0);
    second.audio.currentTime = 7;
    fireEvent.timeUpdate(second.audio);
    expect(slider().value).toBe('35');
    fireEvent.click(screen.getByRole('button',{name:'Escenario siguiente'}));
    expect(slider().max).toBe('45');
    expect(slider().value).toBe('7');
    expect(screen.getByText('Restante −0:38')).toBeTruthy();
    fireEvent.error(second.audio);
    expect(slider().disabled).toBe(true);
    fireEvent.canPlay(second.audio);
    expect(slider().value).toBe('7');
    fireEvent.click(screen.getByRole('button',{name:'Escenario siguiente'}));
    expect(slider().disabled).toBe(true);
    expect(second.play).not.toHaveBeenCalled();
    expect(screen.getAllByRole('checkbox').every(input => !(input as HTMLInputElement).checked)).toBe(true);
  });

  it('does not automatically advance when the timeline is explicitly moved to the end', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},
    ]}>
      <audio data-scenario-index="0" aria-label="First"/>
      <audio data-scenario-index="1" aria-label="Second"/>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    Object.defineProperty(first.audio,'duration',{configurable:true,value:30});
    fireEvent.loadedMetadata(first.audio);
    openListeningSettings();
    fireEvent.click(screen.getByRole('button',{name:/Escuchar escenarios consecutivamente/}));
    await first.play();
    fireEvent.change(screen.getByRole('slider',{name:'Posición de reproducción'}),{target:{value:'30'}});
    expect(first.audio.currentTime).toBe(30);
    fireEvent.ended(first.audio);
    expect(second.play).not.toHaveBeenCalled();
  });

  it('shows one scenario without remounting players or losing checks and positions', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},{title:'Missing',available:false},
    ]}>
      <LibraryScenarioVisibility index={0}>
        <article id="library-scenario-1" tabIndex={-1} aria-label="First scenario">
          <audio data-scenario-index="0" aria-label="First" src="https://storage.invalid/first"/>
          <LibraryScenarioReviewCheck index={0} available/>
        </article>
      </LibraryScenarioVisibility>
      <LibraryScenarioVisibility index={1}>
        <article id="library-scenario-2" tabIndex={-1} aria-label="Second scenario">
          <audio data-scenario-index="1" aria-label="Second" src="https://storage.invalid/second"/>
          <LibraryScenarioReviewCheck index={1} available/>
        </article>
      </LibraryScenarioVisibility>
      <LibraryScenarioVisibility index={2}>
        <article id="library-scenario-3" tabIndex={-1} aria-label="Missing scenario">No audio</article>
      </LibraryScenarioVisibility>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    const firstArticle = screen.getByRole('article',{name:'First scenario'});
    const secondArticle = screen.getByRole('article',{name:'Second scenario'});
    Object.defineProperty(secondArticle,'scrollIntoView',{configurable:true,value:vi.fn()});
    first.audio.currentTime = 7;
    second.audio.currentTime = 4;
    first.audio.src = 'https://storage.invalid/renewed-first';
    await first.play();
    fireEvent.click(screen.getByRole('button',{name:'Revisar uno a la vez'}));
    expect(screen.getAllByRole('article')).toEqual([firstArticle]);
    expect(first.pause).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Comprobar y continuar'}));
    expect(screen.getAllByRole('article')).toEqual([secondArticle]);
    expect(document.activeElement).toBe(secondArticle);
    expect(first.pause).toHaveBeenCalledOnce();
    expect(second.play).not.toHaveBeenCalled();
    expect(first.audio.isConnected).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Ver todos los escenarios'}));
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(screen.getByLabelText('First')).toBe(first.audio);
    expect(first.audio.src).toBe('https://storage.invalid/renewed-first');
    expect(first.audio.currentTime).toBe(7);
    expect(second.audio.currentTime).toBe(4);
    expect((screen.getByRole('checkbox',{name:'Comprobación editorial del escenario 1'}) as HTMLInputElement).checked).toBe(true);
  });

  it('filters review without changing global checks and navigates only matching scenarios', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true,reviewCount:1},
      {title:'Second',available:true},
      {title:'Third',available:true,reviewCount:2},
      {title:'Missing',available:false},
    ]}>
      {['First','Second','Third','Missing'].map((title,index) =>
        <LibraryScenarioVisibility key={index} index={index}>
          <article id={'library-scenario-' + (index+1)} tabIndex={-1} aria-label={title + ' scenario'}>
            {index < 3 && <audio data-scenario-index={index} aria-label={title}/>}
            <LibraryScenarioReviewCheck index={index} available={index < 3}/>
          </article>
        </LibraryScenarioVisibility>
      )}
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    const third = mockAudio('Third');
    fireEvent.click(screen.getByRole('checkbox',{name:'Comprobación editorial del escenario 1'}));
    await second.play();
    second.audio.currentTime = 9;
    fireEvent.click(screen.getByRole('button',{name:'Con avisos (2)'}));
    expect(second.pause).toHaveBeenCalledOnce();
    expect(screen.getAllByRole('article').map(article => article.getAttribute('aria-label'))).toEqual(['First scenario','Third scenario']);
    fireEvent.click(screen.getByRole('button',{name:'Escenario siguiente'}));
    expect((screen.getByLabelText('Ir a escenario') as HTMLSelectElement).value).toBe('2');
    expect(third.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Comprobados (1)'}));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    fireEvent.click(screen.getByRole('checkbox',{name:'Comprobación editorial del escenario 1'}));
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    expect((screen.getByRole('button',{name:'Reproducir escenario'}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Problemas de audio (1)'}));
    expect(screen.getByRole('article',{name:'Missing scenario'})).toBeTruthy();
    fireEvent.error(third.audio);
    expect(screen.getByRole('article',{name:'Third scenario'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Todos (4)'}));
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(screen.getByLabelText('Second')).toBe(second.audio);
    expect(second.audio.currentTime).toBe(9);
    expect(screen.getByText('0 de 4 escenarios con comprobación editorial manual.')).toBeTruthy();
    expect(first.play).not.toHaveBeenCalled();
  });

  it('keeps essential review controls visible and advanced settings reversible without losing listening state', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},
    ]}>
      <audio data-scenario-index="0" aria-label="First"/>
      <LibraryScenarioReviewCheck index={0} available/>
      <audio data-scenario-index="1" aria-label="Second"/>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    const settings = screen.getByRole('button',{name:/Configuración de escucha/});
    expect(settings.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('group',{name:'Atajos de escucha'})).toBeNull();
    expect(screen.queryByRole('combobox',{name:'Velocidad de reproducción'})).toBeNull();
    expect(screen.getByRole('group',{name:'Filtros de revisión'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'Reproducir escenario'})).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    openListeningSettings();
    fireEvent.change(screen.getByRole('combobox',{name:'Velocidad de reproducción'}),{target:{value:'1.5'}});
    fireEvent.click(screen.getByRole('button',{name:/Escuchar escenarios consecutivamente/}));
    fireEvent.click(settings);
    expect(settings.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button',{name:'Detener escucha consecutiva'})).toBeTruthy();
    await first.play();
    fireEvent.ended(first.audio);
    expect(second.play).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button',{name:'Detener escucha consecutiva'}));
    expect(second.pause).toHaveBeenCalledOnce();
    expect(screen.getByText('Escucha consecutiva detenida.')).toBeTruthy();
    openListeningSettings();
    expect((screen.getByRole('combobox',{name:'Velocidad de reproducción'}) as HTMLSelectElement).value).toBe('1.5');
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
  });

  it('does not advance the consecutive queue on a deliberate five-second or native seek to the end', async () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},
    ]}>
      <audio data-scenario-index="0" aria-label="First"/>
      <audio data-scenario-index="1" aria-label="Second"/>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    Object.defineProperty(first.audio,'duration',{configurable:true,value:30});
    openListeningSettings();
    fireEvent.click(screen.getByRole('button',{name:/Escuchar escenarios consecutivamente/}));
    await first.play();
    first.audio.currentTime = 28;
    fireEvent.click(screen.getByRole('button',{name:'Avanzar 5 segundos'}));
    expect(first.audio.currentTime).toBe(30);
    fireEvent.ended(first.audio);
    expect(second.play).not.toHaveBeenCalled();
    first.audio.currentTime = 0;
    await first.play();
    first.audio.currentTime = 30;
    fireEvent.seeking(first.audio);
    fireEvent.ended(first.audio);
    expect(second.play).not.toHaveBeenCalled();
    first.audio.currentTime = 0;
    await first.play();
    fireEvent.pause(first.audio);
    fireEvent.ended(first.audio);
    expect(second.play).not.toHaveBeenCalled();
    await first.play();
    Object.defineProperty(first.audio,'ended',{configurable:true,value:true});
    fireEvent.pause(first.audio);
    fireEvent.ended(first.audio);
    expect(second.play).toHaveBeenCalledOnce();
  });

  it('returns focus to the review summary when recovering an audio removes its card from the error filter', () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},
    ]}>
      <LibraryScenarioVisibility index={0}>
        <article id="library-scenario-1" tabIndex={-1} aria-label="First scenario">
          <audio data-scenario-index="0" aria-label="First"/>
          <LibraryScenarioReviewCheck index={0} available/>
        </article>
      </LibraryScenarioVisibility>
      <LibraryScenarioVisibility index={1}>
        <article id="library-scenario-2" tabIndex={-1} aria-label="Second scenario">
          <audio data-scenario-index="1" aria-label="Second"/>
          <LibraryScenarioReviewCheck index={1} available/>
        </article>
      </LibraryScenarioVisibility>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    fireEvent.error(first.audio);
    fireEvent.click(screen.getByRole('button',{name:'Problemas de audio (1)'}));
    const retry = screen.getByRole('button',{name:'Reintentar carga del audio'});
    retry.focus();
    expect(document.activeElement).toBe(retry);
    fireEvent.canPlay(first.audio);
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    expect(document.activeElement).toBe(screen.getByRole('navigation',{name:'Navegación de escenarios'}));
    expect(screen.getByText('Audio recuperado. Búscalo en Pendientes para volver a comprobarlo.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Pendientes (2)'}));
    expect(screen.getAllByRole('article')).toHaveLength(2);
    expect((screen.getByRole('checkbox',{name:'Comprobación editorial del escenario 1'}) as HTMLInputElement).checked).toBe(false);
    expect(first.play).not.toHaveBeenCalled();
    expect(second.play).not.toHaveBeenCalled();
  });

  it('previews pointer scrubbing without repeated remote seeks and commits only on release', () => {
    render(<LibraryPlaybackGroup scenarios={[
      {title:'First',available:true},{title:'Second',available:true},
    ]}>
      <audio data-scenario-index="0" aria-label="First"/>
      <LibraryScenarioReviewCheck index={0} available/>
      <audio data-scenario-index="1" aria-label="Second"/>
    </LibraryPlaybackGroup>);
    const first = mockAudio('First');
    const second = mockAudio('Second');
    Object.defineProperty(first.audio,'duration',{configurable:true,value:90});
    let position = 10;
    const writePosition = vi.fn((value: number) => { position = value; });
    Object.defineProperty(first.audio,'currentTime',{configurable:true,get:()=>position,set:writePosition});
    fireEvent.loadedMetadata(first.audio);
    const range = screen.getByRole('slider',{name:'Posición de reproducción'}) as HTMLInputElement;
    const pointer = (type: string) => fireEvent(range,Object.assign(new Event(type,{bubbles:true}),{pointerId:1,button:0,isPrimary:true}));
    pointer('pointerdown');
    for (const value of ['20','30','50']) fireEvent.change(range,{target:{value}});
    expect(range.value).toBe('50');
    expect(writePosition).not.toHaveBeenCalled();
    expect(position).toBe(10);
    pointer('pointerup');
    expect(writePosition).toHaveBeenCalledTimes(1);
    expect(position).toBe(50);
    pointer('pointerdown');
    fireEvent.change(range,{target:{value:'70'}});
    pointer('pointercancel');
    expect(range.value).toBe('50');
    expect(writePosition).toHaveBeenCalledTimes(1);
    // Keyboard and assistive technology changes still seek immediately.
    fireEvent.change(range,{target:{value:'55'}});
    expect(position).toBe(55);
    expect(writePosition).toHaveBeenCalledTimes(2);
    expect(first.play).not.toHaveBeenCalled();
    expect(second.play).not.toHaveBeenCalled();
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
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
