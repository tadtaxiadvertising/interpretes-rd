'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import LibraryPlaybackTimeline from './LibraryPlaybackTimeline';

import { deriveLibraryReviewState, resolveLibraryReviewSelection, REVIEW_FILTERS, type LibraryReviewScenario, type ReviewFilter } from '@/lib/roleplay-library-review-state';

const EMPTY_SCENARIOS: readonly LibraryReviewScenario[] = [];
const MAX_CONCURRENT_RENEWALS = 4;
type RenewalRequest = { controller: AbortController; timer: ReturnType<typeof setTimeout> };

const REVIEW_PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2] as const;
type ReviewPlaybackRate = (typeof REVIEW_PLAYBACK_RATES)[number];

function applyReviewPlaybackRate(audio: HTMLAudioElement, rate: ReviewPlaybackRate) {
  if (audio.defaultPlaybackRate !== rate) audio.defaultPlaybackRate = rate;
  if (audio.playbackRate !== rate) audio.playbackRate = rate;
}

function focusScenario(section: HTMLElement | null, index: number) {
  const article = section?.querySelector<HTMLElement>('#library-scenario-' + (index + 1));
  if (!article || article.closest('[hidden]')) return;
  article.focus({ preventScroll: true });
  article.scrollIntoView({ block: 'start', behavior: 'instant' });
}

const VisibilityContext = createContext<{ selected: number; individual: boolean; matching: ReadonlySet<number> } | null>(null);

const ReviewContext = createContext<{
  checked: ReadonlySet<number>;
  failed: ReadonlySet<number>;
  retry: (index: number) => void;
  renew?: (index: number) => void;
  renewing: ReadonlySet<number>;
  renewalLimitReached: boolean;
  renewalMessages: ReadonlyMap<number, string>;
  toggle: (index: number, value: boolean) => void;
  advance: (index: number) => void;
} | null>(null);

/** Keep all native players mounted, including renewed URLs and saved positions.
 * Hidden cards are removed from the accessibility tree and keyboard navigation. */
export function LibraryScenarioVisibility({ index, children }: { index: number; children: ReactNode }) {
  const review = useContext(VisibilityContext);
  return <div hidden={Boolean(review && (!review.matching.has(index) || (review.individual && review.selected !== index)))}>{children}</div>;
}

/** Explicit, reversible, session-local check; never inferred from playback. */
export function LibraryScenarioReviewCheck({ index, available }: { index: number; available: boolean }) {
  const review = useContext(ReviewContext);
  if (!review) return null;
  const failed = review.failed.has(index);
  const playable = available && !failed;
  return (
    <div className="mt-4 border-t border-[var(--border)] pt-3">
      <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-[var(--foreground)]">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--theme-link)] focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)] focus-visible:outline-offset-2" checked={playable && review.checked.has(index)}
          disabled={!playable} onChange={event => review.toggle(index, event.target.checked)}
          aria-label={`Comprobación editorial del escenario ${index + 1}`} />
        Comprobación editorial realizada
      </label>
      {failed && <div className="mb-2 space-y-2 rounded-lg border border-[var(--theme-control-border)] p-3">
        <p role="alert" className="text-sm text-[var(--theme-warning)]">No se pudo cargar o reproducir este audio. La comprobación manual queda pendiente.</p>
        <button type="button" disabled={review.renewing.has(index)} onClick={() => review.retry(index)} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Reintentar carga del audio</button>
        {review.renew && <button type="button" disabled={review.renewing.has(index) || review.renewalLimitReached} onClick={() => review.renew?.(index)} className="theme-action-secondary ml-2 min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">{review.renewing.has(index) ? 'Renovando enlace…' : 'Renovar enlace de audio'}</button>}
        {review.renew && review.renewalLimitReached && !review.renewing.has(index) && <p className="text-xs text-[var(--text-secondary)]">Hay cuatro renovaciones en curso. Puedes reintentar al finalizar una.</p>}
        {review.renewalMessages.get(index) && <p aria-live="polite" className="text-xs text-[var(--text-secondary)]">{review.renewalMessages.get(index)}</p>}
        <p className="text-xs text-[var(--text-secondary)]">{review.renew ? 'Si el enlace caducó, renueva solo este audio. Las otras comprobaciones se conservan.' : 'Si el enlace caducó, vuelve a abrir la plantilla para obtener otro. La revisión manual es temporal.'}</p>
      </div>}
      {playable ? (
        <button type="button" onClick={() => review.advance(index)}
          className="theme-action-secondary mt-2 inline-flex min-h-11 w-full items-center justify-center rounded-lg px-4 py-2 text-sm font-semibold sm:w-auto">
          {review.checked.has(index) ? 'Continuar revisión' : 'Comprobar y continuar'}
        </button>
      ) : <p className="text-xs text-[var(--text-secondary)]">No se puede marcar sin un audio disponible para revisar.</p>}
    </div>
  );
}

/** Coordinate native controls within this review only. Consecutive playback
 * requires explicit opt-in and a user-started audio; never certify review. */
export default function LibraryPlaybackGroup({ children, scenarios = EMPTY_SCENARIOS, renewal }: { children: ReactNode; scenarios?: readonly LibraryReviewScenario[]; renewal?: { sourceSessionId: string; fingerprint: string } }) {
  const group = useRef<HTMLElement>(null);
  const summary = useRef<HTMLElement>(null);
  const [requestedSelected, setSelected] = useState(0);
  const [filter, setFilter] = useState<ReviewFilter>('all');
  const [individual, setIndividual] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const requestedFocus = useRef<number | null>(null);
  const [playingIndex, setPlayingIndex] = useState<number | null>(null);
  const [consecutive, setConsecutive] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<ReviewPlaybackRate>(1);
  const playbackRateRef = useRef<ReviewPlaybackRate>(1);
  const consecutiveEnabled = useRef(false);
  const activeAudio = useRef<HTMLAudioElement | null>(null);
  const playbackAttempt = useRef(0);
  const [listeningMessage, setListeningMessage] = useState('');
  const [finished, setFinished] = useState<ReadonlySet<number>>(() => new Set());
  const [checked, setChecked] = useState<ReadonlySet<number>>(() => new Set());
  const [failed, setFailed] = useState<ReadonlySet<number>>(() => new Set());
  const renewalRequests = useRef(new Map<number, RenewalRequest>());
  const [renewing, setRenewing] = useState<ReadonlySet<number>>(() => new Set());
  const [renewalMessages, setRenewalMessages] = useState<ReadonlyMap<number, string>>(() => new Map());
  useEffect(() => {
    const section = group.current;
    if (!section) return;
    const requests = renewalRequests.current;
    return () => {
      activeAudio.current = null;
      playbackAttempt.current++;
      const pendingRequests = [...requests.values()];
      requests.clear();
      for (const { controller, timer } of pendingRequests) {
        clearTimeout(timer);
        controller.abort();
      }
      for (const audio of section.querySelectorAll('audio')) {
        if (!audio.paused) audio.pause();
      }
    };
  }, []);
  const reviewState = useMemo(() => deriveLibraryReviewState(scenarios, checked, failed, finished), [scenarios, checked, failed, finished]);
  const { indices, playableIndices, failedIndices, finishedCount } = reviewState;
  const playable = (index: number) => playableIndices.has(index);
  const availableCount = playableIndices.size;
  const checkedCount = indices.checked.length;
  const pending = indices.pending;
  const matchingIndices = indices[filter];
  const matching = useMemo(() => new Set(matchingIndices), [matchingIndices]);
  const { selected, previousIndex, followingIndex } = resolveLibraryReviewSelection(matchingIndices, requestedSelected);
  const visibleSelected = individual ? selected : -1;
  const visibility = useMemo(() => ({ selected: visibleSelected, individual, matching }), [individual, visibleSelected, matching]);
  const mediaIndex = (target: EventTarget | null) => {
    if (!(target instanceof HTMLAudioElement)) return undefined;
    const value = target.dataset.scenarioIndex;
    if (value === undefined || !/^[0-9]+$/.test(value)) return undefined;
    const index = Number(value);
    return scenarios[index]?.available ? index : undefined;
  };
  const changePlaybackRate = (value: string) => {
    const rate = REVIEW_PLAYBACK_RATES.find(option => String(option) === value);
    if (rate === undefined) return;
    playbackRateRef.current = rate;
    setPlaybackRate(rate);
    for (const audio of group.current?.querySelectorAll<HTMLAudioElement>('audio[data-scenario-index]') ?? []) {
      if (mediaIndex(audio) !== undefined) applyReviewPlaybackRate(audio, rate);
    }
  };
  const stopSequence = () => {
    activeAudio.current = null;
    playbackAttempt.current++;
  };
  const pauseOtherScenarios = (index: number) => {
    for (const audio of group.current?.querySelectorAll('audio') ?? []) {
      if (mediaIndex(audio) !== index && !audio.paused) audio.pause();
    }
    if ((activeAudio.current && mediaIndex(activeAudio.current) !== index) ||
        (playingIndex !== null && playingIndex !== index)) {
      stopSequence();
      setPlayingIndex(null);
    }
  };
  const changeFilter = (next: ReviewFilter) => {
    if (next === filter) return;
    stopSequence();
    for (const audio of group.current?.querySelectorAll('audio') ?? []) {
      if (!audio.paused) audio.pause();
    }
    setPlayingIndex(null);
    setListeningMessage('');
    const nextSelection = indices[next];
    setSelected(nextSelection.includes(selected) ? selected : (nextSelection[0] ?? -1));
    setFilter(next);
  };
  const selectScenario = (index: number) => {
    if (!Number.isInteger(index) || index < 0 || index >= scenarios.length) return;
    if (individual) pauseOtherScenarios(index);
    setSelected(index);
  };
  const toggleIndividual = () => {
    if (!individual) pauseOtherScenarios(selected);
    setIndividual(!individual);
  };
  const stopListening = () => {
    stopSequence();
    setPlayingIndex(null);
    consecutiveEnabled.current = false;
    setConsecutive(false);
    setListeningMessage('Escucha consecutiva detenida.');
    for (const audio of group.current?.querySelectorAll('audio') ?? []) {
      if (!audio.paused) audio.pause();
    }
  };
  const retry = (index: number) => {
    if (!failed.has(index) || renewalRequests.current.has(index)) return;
    const audio = group.current?.querySelector<HTMLAudioElement>('audio[data-scenario-index="' + index + '"]');
    if (!audio) return;
    applyReviewPlaybackRate(audio, playbackRateRef.current);
    audio.load();
    applyReviewPlaybackRate(audio, playbackRateRef.current);
  };
  const renew = async (index: number) => {
    if (!renewal || !failed.has(index) || renewalRequests.current.has(index) ||
        renewalRequests.current.size >= MAX_CONCURRENT_RENEWALS) return;
    const section = group.current;
    const audio = section?.querySelector<HTMLAudioElement>('audio[data-scenario-index="' + index + '"]');
    if (!section || !audio) return;
    const controller = new AbortController();
    const current = () => renewalRequests.current.get(index)?.controller === controller &&
      group.current === section && section.contains(audio);
    const release = () => {
      if (!current()) return;
      renewalRequests.current.delete(index);
      setRenewing(previous => new Set([...previous].filter(value => value !== index)));
    };
    const timer = setTimeout(() => {
      if (current()) {
        setRenewalMessages(previous => new Map(previous).set(index, 'La renovación tardó demasiado. Inténtalo de nuevo.'));
        release();
      }
      controller.abort();
    }, 15000);
    renewalRequests.current.set(index, { controller, timer });
    setRenewing(previous => new Set([...previous, index]));
    setRenewalMessages(previous => new Map(previous).set(index, ''));
    try {
      const response = await fetch('/api/admin/roleplays/library/preview', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...renewal, index }), signal: controller.signal,
      });
      const body = await response.json();
      const url = body?.data?.audioUrl;
      if (!response.ok || body?.success !== true || typeof url !== 'string' || new URL(url).protocol !== 'https:') throw new Error();
      if (!current() || controller.signal.aborted) return;
      setFailed(previous => new Set([...previous, index]));
      setChecked(previous => new Set([...previous].filter(value => value !== index)));
      setFinished(previous => new Set([...previous].filter(value => value !== index)));
      if (!audio.paused) audio.pause();
      audio.src = url;
      applyReviewPlaybackRate(audio, playbackRateRef.current);
      audio.load();
      applyReviewPlaybackRate(audio, playbackRateRef.current);
      setRenewalMessages(previous => new Map(previous).set(index, 'Enlace renovado. Comprueba el audio de nuevo.'));
    } catch {
      if (current()) setRenewalMessages(previous => new Map(previous).set(index, 'No se pudo renovar el enlace. Inténtalo de nuevo o vuelve a la biblioteca si cambió la plantilla.'));
    } finally {
      clearTimeout(timer);
      release();
    }
  };
  // One set of playback actions for touch controls and focused keyboard shortcuts.
  const runListeningAction = (key: string) => {
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const next = key === 'ArrowUp' ? previousIndex : followingIndex;
      if (next === undefined) return;
      stopSequence();
      for (const audio of group.current?.querySelectorAll('audio') ?? []) {
        if (!audio.paused) audio.pause();
      }
      setPlayingIndex(null);
      setSelected(next);
      setListeningMessage('');
      return;
    }
    if (!matching.has(selected) || !playable(selected) || renewalRequests.current.has(selected)) return;
    const section = group.current;
    const audio = section?.querySelector<HTMLAudioElement>('audio[data-scenario-index="' + selected + '"]');
    if (!section || !audio) return;
    if (key === ' ') {
      if (!audio.paused) {
        stopSequence();
        setPlayingIndex(null);
        audio.pause();
        return;
      }
      const attempt = ++playbackAttempt.current;
      activeAudio.current = audio;
      const blocked = () => {
        if (group.current !== section || playbackAttempt.current !== attempt || activeAudio.current !== audio) return;
        stopSequence();
        setListeningMessage('No se pudo iniciar el audio. Pulsa reproducir para intentarlo de nuevo.');
      };
      try {
        applyReviewPlaybackRate(audio, playbackRateRef.current);
        void audio.play().catch(blocked);
      } catch { blocked(); }
      return;
    }
    if (Number.isFinite(audio.duration) && audio.duration > 0 && Number.isFinite(audio.currentTime)) {
      const position = Math.max(0, Math.min(audio.duration, audio.currentTime + (key === 'ArrowLeft' ? -5 : 5)));
      // Match timeline seeking: explicitly moving to the end is not a
      // request to start another scenario.
      if (position >= audio.duration) stopSequence();
      try {
        audio.currentTime = position;
      } catch {
        setListeningMessage('No se pudo cambiar la posición. Usa los controles del audio.');
      }
    }
  };
  const handleReviewShortcut = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.repeat || event.nativeEvent.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (![' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    runListeningAction(event.key);
  };
  const selectedPlayable = matching.has(selected) && playable(selected) && !renewing.has(selected);
  const nextPending = pending.find(index => index > selected) ?? pending[0];
  const preserveFocusBeforeHide = (index: number) => {
    if (group.current?.querySelector('#library-scenario-' + (index + 1))?.contains(document.activeElement)) {
      summary.current?.focus({ preventScroll: true });
    }
  };
  const toggle = (index: number, value: boolean) => {
    if (!playable(index)) return;
    // An explicit check can remove a card from the active filter.
    if ((filter === 'pending' && value) || (filter === 'checked' && !value)) {
      stopSequence();
      const audio = group.current?.querySelector<HTMLAudioElement>('audio[data-scenario-index="' + index + '"]');
      if (audio && !audio.paused) audio.pause();
      setPlayingIndex(previous => previous === index ? null : previous);
      preserveFocusBeforeHide(index);
    }
    setChecked(previous => {
      const next = new Set(previous);
      if (value) next.add(index); else next.delete(index);
      return next;
    });
  };
  const reviewIndices = indices.advisory;

  useEffect(() => {
    if (requestedFocus.current !== selected) return;
    requestedFocus.current = null;
    focusScenario(group.current, selected);
  }, [selected, individual, filter]);
  const jump = (index: number) => {
    stopSequence();
    if (!matching.has(index)) changeFilter('all');
    selectScenario(index);
    if (!matching.has(index) || (individual && index !== selected)) {
      requestedFocus.current = index;
    } else {
      focusScenario(group.current, index);
    }
  };
  const advance = (index: number) => {
    if (!playable(index)) return;
    const remaining = pending.filter(candidate => candidate !== index && matching.has(candidate));
    const next = remaining.find(candidate => candidate > index) ?? remaining[0];
    toggle(index, true);
    stopSequence();
    setPlayingIndex(null);
    // Explicit editorial advancement pauses playback without resetting position.
    for (const audio of group.current?.querySelectorAll('audio') ?? []) {
      if (!audio.paused) audio.pause();
    }
    if (next !== undefined) {
      setSelected(next);
      jump(next);
    } else {
      setSelected(index);
      summary.current?.focus({ preventScroll: true });
      summary.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  };
  return (
    <section ref={group} aria-label="Escenarios de la plantilla" className="space-y-4"
      onPlayCapture={event => {
        const current = event.target;
        if (!(current instanceof HTMLAudioElement)) return;
        const index = mediaIndex(current);
        if (index !== undefined) {
          if (!matching.has(index) || (individual && index !== selected && activeAudio.current !== current)) { current.pause(); return; }
          applyReviewPlaybackRate(current, playbackRateRef.current);
          setSelected(index);
          setPlayingIndex(index);
        }
        if (activeAudio.current !== current) playbackAttempt.current++;
        activeAudio.current = current;
        if (consecutiveEnabled.current) setListeningMessage('');
        for (const audio of event.currentTarget.querySelectorAll('audio')) {
          if (audio !== current && !audio.paused) audio.pause();
        }
      }}
      onPauseCapture={event => {
        const index = mediaIndex(event.target);
        if (index !== undefined) {
          setPlayingIndex(previous => previous === index ? null : previous);
          // A natural ending can dispatch pause before ended. Preserve that
          // chain, but a manual native pause must not advance it.
          if (event.target instanceof HTMLAudioElement && !event.target.ended && activeAudio.current === event.target) stopSequence();
        }
      }}
      onErrorCapture={event => {
        const index = mediaIndex(event.target);
        if (index === undefined) return;
        setPlayingIndex(previous => previous === index ? null : previous);
        if (filter === 'pending' || filter === 'checked') {
          preserveFocusBeforeHide(index);
          if (index === selected) setListeningMessage('El audio falló. Consulta Problemas de audio para recuperarlo.');
        }
        if (activeAudio.current === event.target) {
          stopSequence();
          if (consecutiveEnabled.current) setListeningMessage('Escucha detenida por un error de audio. Recupera el escenario y pulsa reproducir de nuevo.');
        }
        setFailed(previous => previous.has(index) ? previous : new Set([...previous, index]));
        // A playback failure invalidates the local check and completion indicator.
        setChecked(previous => new Set([...previous].filter(value => value !== index)));
        setFinished(previous => new Set([...previous].filter(value => value !== index)));
      }}
      onLoadedMetadataCapture={event => {
        if (event.target instanceof HTMLAudioElement && mediaIndex(event.target) !== undefined) {
          applyReviewPlaybackRate(event.target, playbackRateRef.current);
        }
      }}
      onCanPlayCapture={event => {
        const index = mediaIndex(event.target);
        if (index === undefined) return;
        if (failed.has(index) && filter === 'audio') {
          preserveFocusBeforeHide(index);
          setListeningMessage('Audio recuperado. Búscalo en Pendientes para volver a comprobarlo.');
        }
        setFailed(previous => previous.has(index) ? new Set([...previous].filter(value => value !== index)) : previous);
      }}
      onSeekingCapture={event => {
        const audio = event.target;
        if (audio instanceof HTMLAudioElement && mediaIndex(audio) !== undefined &&
            activeAudio.current === audio && Number.isFinite(audio.duration) &&
            audio.duration > 0 && audio.currentTime >= audio.duration) stopSequence();
      }}
      onEndedCapture={event => {
        const index = mediaIndex(event.target);
        if (index === undefined || !playable(index)) return;
        setPlayingIndex(previous => previous === index ? null : previous);
        setFinished(previous => previous.has(index) ? previous : new Set([...previous, index]));
        if (!consecutiveEnabled.current || activeAudio.current !== event.target) return;
        stopSequence();
        const nextIndex = index + 1;
        if (nextIndex >= scenarios.length) {
          setListeningMessage('Fin de la escucha consecutiva.');
          return;
        }
        const next = group.current?.querySelector<HTMLAudioElement>('audio[data-scenario-index="' + nextIndex + '"]');
        if (!matching.has(nextIndex)) {
          setListeningMessage('Escucha detenida: el siguiente escenario no coincide con el filtro.');
          return;
        }
        if (!playable(nextIndex) || renewalRequests.current.has(nextIndex) || !next) {
          setListeningMessage('Escucha detenida: el siguiente escenario no tiene audio disponible.');
          return;
        }
        activeAudio.current = next;
        const attempt = ++playbackAttempt.current;
        setSelected(nextIndex);
        const onBlocked = () => {
          if (playbackAttempt.current !== attempt || activeAudio.current !== next) return;
          stopSequence();
          setListeningMessage('No se pudo iniciar el siguiente audio. Pulsa reproducir para continuar.');
        };
        try {
          if (next.ended) next.currentTime = 0;
          applyReviewPlaybackRate(next, playbackRateRef.current);
          void next.play().catch(onBlocked);
        } catch { onBlocked(); }
      }}>
      {scenarios.length > 0 && (
        <nav ref={summary} tabIndex={-1} aria-label="Navegación de escenarios" className="scroll-mt-24 space-y-3 rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] p-4 focus:outline-2 focus:outline-[var(--theme-focus)] focus:outline-offset-2">
          <p role="status" className="text-sm font-semibold text-[var(--foreground)]">{finishedCount} de {availableCount} audios disponibles llegaron al final{availableCount < scenarios.length ? ` · ${scenarios.length - availableCount} sin audio disponible` : ''}.</p>
          {availableCount > 0 && <progress aria-label="Audios que llegaron al final" value={finishedCount} max={availableCount} className="h-2 w-full accent-[var(--theme-link)]" />}
          <p className="text-xs text-[var(--text-secondary)]">Indicador temporal de reproducción, no certifica una revisión completa. Se reinicia al salir.</p>
          <div className="space-y-2 rounded-lg border border-[var(--theme-control-border)] p-3">
            <p aria-live="polite" className="text-sm font-semibold text-[var(--foreground)]">{checkedCount} de {scenarios.length} escenarios con comprobación editorial manual.</p>
            <progress aria-label="Comprobación editorial manual" value={checkedCount} max={scenarios.length} className="h-2 w-full accent-[var(--theme-link)]" />
            <p className="text-xs text-[var(--text-secondary)]">Marca cada escenario después de comprobar su audio, hablante, idioma e instrucciones. Es una ayuda temporal: no modifica la plantilla ni autoriza su asignación.</p>
            <button type="button" disabled={nextPending === undefined} onClick={() => {
              if (nextPending !== undefined) { setSelected(nextPending); jump(nextPending); }
            }} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">Siguiente comprobación pendiente</button>
            {checkedCount === scenarios.length && <p className="text-sm font-medium text-[var(--theme-success)]">Todos los escenarios están marcados manualmente. La asignación conserva sus validaciones independientes.</p>}
            {availableCount < scenarios.length && <p className="text-xs text-[var(--text-secondary)]">Los escenarios sin audio disponible no pueden marcarse.</p>}
          </div>
          {failedIndices.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--theme-control-border)] p-3">
              <p className="text-sm text-[var(--theme-warning)]">{failedIndices.length} audios con error de reproducción en esta revisión.</p>
              <button type="button" onClick={() => { setSelected(failedIndices[0]); jump(failedIndices[0]); }} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Ver primer audio con error</button>
            </div>
          )}
          {reviewIndices.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--theme-control-border)] p-3">
              <p className="text-sm text-[var(--text-secondary)]">{reviewIndices.length} de {scenarios.length} escenarios con avisos editoriales. Son orientativos, no bloquean la asignación.</p>
              <button type="button" onClick={() => { setSelected(reviewIndices[0]); jump(reviewIndices[0]); }} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Ver primer aviso</button>
            </div>
          )}
          <div className="space-y-2 border-t border-[var(--border)] pt-3">
            <p className="text-sm font-semibold text-[var(--foreground)]">Filtrar revisión</p>
            <div role="group" aria-label="Filtros de revisión" className="flex flex-wrap gap-2">
              {REVIEW_FILTERS.map(option => <button key={option.id} type="button" aria-pressed={filter === option.id}
                onClick={() => changeFilter(option.id)} className={`min-h-11 rounded-lg px-3 py-2 text-xs font-semibold ${filter === option.id ? 'theme-action-primary' : 'theme-action-secondary'}`}>
                {option.label} ({indices[option.id].length})
              </button>)}
            </div>
            <p aria-live="polite" className="text-xs text-[var(--text-secondary)]">{matchingIndices.length} de {scenarios.length} escenarios coinciden. El progreso general no cambia con los filtros.</p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor="library-scenario-select" className="mb-1 block text-sm font-semibold text-[var(--foreground)]">Ir a escenario</label>
              <select id="library-scenario-select" disabled={selected < 0} value={selected} onChange={event => selectScenario(Number(event.target.value))}
                className="min-h-11 w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 py-2 text-base text-[var(--theme-control-text)] focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)] focus-visible:outline-offset-2">
                {selected < 0 && <option value={-1}>Sin coincidencias</option>}
                {scenarios.map((scenario, index) => matching.has(index) && <option key={index} value={index}>{index + 1}. {scenario.title}{failed.has(index) ? ' — Error de audio' : !scenario.available ? ' — Sin audio' : finished.has(index) ? ' — Llegó al final' : ''}{(scenario.reviewCount ?? 0) > 0 ? ' — Revisar metadatos' : ''}{playable(index) && checked.has(index) ? ' — Comprobado manualmente' : ''}</option>)}
              </select>
            </div>
            <button type="button" disabled={selected < 0} onClick={() => jump(selected)} className="theme-action-secondary min-h-11 rounded-lg px-4 py-2 text-sm font-semibold">Ir</button>
          </div>
          <div className="rounded-lg border border-[var(--theme-control-border)]">
            <button type="button" aria-expanded={settingsOpen} aria-controls="library-listening-settings" onClick={() => setSettingsOpen(previous => !previous)}
              className="flex min-h-11 w-full flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm font-semibold text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]">
              <span>Configuración de escucha</span>
              <span className="text-xs font-normal text-[var(--text-secondary)]">{playbackRate}× · {consecutive ? 'Consecutiva activa' : 'Manual'} · {settingsOpen ? 'Ocultar' : 'Mostrar'}</span>
            </button>
            <div id="library-listening-settings" hidden={!settingsOpen} className="space-y-2 border-t border-[var(--border)] p-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1">
                <label htmlFor="library-playback-rate" className="mb-1 block text-sm font-semibold text-[var(--foreground)]">Velocidad de reproducción</label>
                <select id="library-playback-rate" value={playbackRate} onChange={event => changePlaybackRate(event.target.value)}
                  className="min-h-11 w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 py-2 text-base text-[var(--theme-control-text)] focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]">
                  {REVIEW_PLAYBACK_RATES.map(rate => <option key={rate} value={rate}>{rate}×{rate === 1 ? ' — Normal' : ''}</option>)}
                </select>
              </div>
              {playbackRate !== 1 && <button type="button" onClick={() => changePlaybackRate('1')} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Restablecer 1×</button>}
            </div>
            <p className="text-xs text-[var(--text-secondary)]">Se aplica a los audios de esta revisión, sin cambiar los archivos ni las comprobaciones. Se restablece al salir.</p>
            <button type="button" aria-pressed={consecutive} onClick={() => {
                const enabled = !consecutiveEnabled.current;
                consecutiveEnabled.current = enabled;
                setConsecutive(enabled);
                setListeningMessage('');
                if (!enabled) stopSequence();
              }} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">
              Escuchar escenarios consecutivamente: {consecutive ? 'activado' : 'desactivado'}
            </button>
            <p className="text-xs text-[var(--text-secondary)]">Pulsa reproducir en un escenario para empezar. Se detiene ante un audio no disponible o al terminar; no confirma la revisión editorial.</p>
            <div tabIndex={0} role="group" aria-label="Atajos de escucha" aria-keyshortcuts="Space ArrowLeft ArrowRight ArrowUp ArrowDown" onKeyDown={handleReviewShortcut}
              className="rounded-lg border border-[var(--theme-control-border)] p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-focus)]">
              <p className="text-sm font-semibold text-[var(--foreground)]">Atajos de escucha</p>
              <p aria-live="polite" className="mt-1 text-sm text-[var(--text-secondary)]">{selected < 0 ? 'Sin coincidencias' : 'Escenario ' + (selected + 1) + ': ' + scenarios[selected]?.title + (!playable(selected) ? ' — Audio no disponible' : '')}</p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">Con el foco en este panel: Espacio reproduce o pausa; ← / → retrocede o avanza 5 segundos; ↑ / ↓ cambia de escenario sin reproducirlo.</p>
            </div>
            </div>
          </div>
        </nav>
      )}
      {scenarios.length > 0 && (
        <div aria-label="Controles rápidos de reproducción" role="group" className="sticky top-0 z-20 space-y-2 rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-panel)] p-2 shadow-md sm:p-3">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <p className="min-w-0 truncate text-sm font-semibold text-[var(--foreground)]" title={scenarios[selected]?.title}>{selected < 0 ? 'Sin coincidencias' : 'Escenario ' + (selected + 1) + ' de ' + scenarios.length + ' · ' + scenarios[selected]?.title}</p>
            <span className="shrink-0 text-xs tabular-nums text-[var(--text-secondary)]">{playbackRate}×</span>
          </div>
          <LibraryPlaybackTimeline key={selected} group={group} index={selected} enabled={selectedPlayable} onSeekEnd={stopSequence} />
          <div className="grid grid-cols-5 gap-1 sm:gap-2">
            <button type="button" disabled={previousIndex === undefined} aria-label="Escenario anterior" onClick={() => runListeningAction('ArrowUp')} className="theme-action-secondary min-h-11 min-w-0 rounded-lg px-1 text-sm font-semibold disabled:opacity-50">←</button>
            <button type="button" disabled={!selectedPlayable} aria-label="Retroceder 5 segundos" onClick={() => runListeningAction('ArrowLeft')} className="theme-action-secondary min-h-11 min-w-0 rounded-lg px-1 text-sm font-semibold disabled:opacity-50">−5 s</button>
            <button type="button" disabled={!selectedPlayable} aria-label={playingIndex === selected ? 'Pausar escenario' : 'Reproducir escenario'} onClick={() => runListeningAction(' ')} className="theme-action-primary min-h-11 min-w-0 rounded-lg px-1 text-sm font-semibold disabled:opacity-50">{playingIndex === selected ? 'Ⅱ' : '▶'}</button>
            <button type="button" disabled={!selectedPlayable} aria-label="Avanzar 5 segundos" onClick={() => runListeningAction('ArrowRight')} className="theme-action-secondary min-h-11 min-w-0 rounded-lg px-1 text-sm font-semibold disabled:opacity-50">+5 s</button>
            <button type="button" disabled={followingIndex === undefined} aria-label="Escenario siguiente" onClick={() => runListeningAction('ArrowDown')} className="theme-action-secondary min-h-11 min-w-0 rounded-lg px-1 text-sm font-semibold disabled:opacity-50">→</button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1">
            <button type="button" disabled={selected < 0} onClick={() => jump(selected)} className="min-h-11 rounded-lg px-2 text-xs font-semibold text-[var(--theme-link)] hover:underline disabled:opacity-50">Ver escenario</button>
            {playingIndex !== null && playingIndex !== selected && <button type="button" onClick={() => {
              stopSequence();
              setPlayingIndex(null);
              for (const audio of group.current?.querySelectorAll('audio') ?? []) { if (!audio.paused) audio.pause(); }
            }} className="theme-action-secondary min-h-11 rounded-lg px-2 text-xs font-semibold">Pausar audio activo</button>}
            <button type="button" aria-pressed={individual} onClick={toggleIndividual} className="theme-action-secondary min-h-11 rounded-lg px-2 text-xs font-semibold">{individual ? (filter === 'all' ? 'Ver todos los escenarios' : 'Ver lista filtrada') : 'Revisar uno a la vez'}</button>
            {consecutive && <button type="button" onClick={stopListening} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Detener escucha consecutiva</button>}
            <span className="text-xs text-[var(--text-secondary)]">{selected < 0 ? 'Sin coincidencias' : !selectedPlayable ? 'Audio no disponible' : individual ? 'Vista individual' : 'Vista completa'}</span>
          </div>
            {listeningMessage && <p aria-live="polite" className="text-sm text-[var(--text-secondary)]">{listeningMessage}</p>}
        </div>
      )}
      <p className="text-sm text-[var(--text-secondary)]">Al reproducir otro escenario se pausa el anterior. Puedes continuar desde donde lo dejaste.</p>
      {matchingIndices.length === 0 && scenarios.length > 0 && <p className="rounded-lg border border-[var(--border)] p-4 text-sm text-[var(--text-secondary)]">No hay escenarios con este filtro. Selecciona Todos para volver a la lista completa.</p>}
      <VisibilityContext.Provider value={visibility}>
      <ReviewContext.Provider value={{ checked, failed, retry, renew: renewal ? renew : undefined, renewing, renewalLimitReached: renewing.size >= MAX_CONCURRENT_RENEWALS, renewalMessages, toggle, advance }}>{children}</ReviewContext.Provider>
      </VisibilityContext.Provider>
    </section>
  );
}
