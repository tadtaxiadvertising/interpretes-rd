'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { buildConsecutivePreviewPlan, consecutivePracticePause, type PreviewSourceTurn } from '@/lib/roleplay-studio/consecutive-preview';

type PreviewPhase = 'idle' | 'playing' | 'practice' | 'repetition' | 'ready' | 'complete' | 'error';

interface StudioConsecutivePreviewProps {
  sourceUrl: string;
  sourceDuration: number;
  segments: readonly PreviewSourceTurn[];
  interruptRevision?: number;
  enabled?: boolean;
  editorial?: boolean;
  onStart?: () => void;
}

function timeLabel(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60).toString().padStart(2, '0');
  const secs = Math.floor(safe % 60).toString().padStart(2, '0');
  return mins + ':' + secs;
}

/**
 * Local-only preview for the administrative editor. It never records audio,
 * persists state, invokes a server action or modifies an assessment.
 */
export default function StudioConsecutivePreview({
  sourceUrl,
  sourceDuration,
  segments,
  interruptRevision = 0,
  enabled = true,
  editorial = false,
  onStart,
}: StudioConsecutivePreviewProps) {
  const result = useMemo(() => {
    try {
      return { plan: buildConsecutivePreviewPlan(segments, sourceDuration, editorial ? 'editor' : 'package'), error: '' };
    } catch (error) {
      return {
        plan: null,
        error: error instanceof Error ? error.message : 'No se pudieron revisar los cortes.',
      };
    }
  }, [segments, sourceDuration, editorial]);
  const turns = useMemo(() => result.plan?.turns ?? [], [result.plan]);

  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<PreviewPhase>('idle');
  const [speed, setSpeed] = useState(1);
  const [multiplier, setMultiplier] = useState(1.25);
  const [fixedSeconds, setFixedSeconds] = useState(1);
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const [deadline, setDeadline] = useState(0);
  const [repeatCount, setRepeatCount] = useState(0);
  const [message, setMessage] = useState('');

  const audio = useRef<HTMLAudioElement | null>(null);
  const activeTurn = useRef<{ id: string; end: number } | null>(null);
  const requestId = useRef(0);

  const stopAudio = useCallback(() => {
    requestId.current++;
    activeTurn.current = null;
    audio.current?.pause();
  }, []);

  const playTurn = useCallback((target: number) => {
    const element = audio.current;
    const turn = turns[target];
    if (!enabled || !sourceUrl || !element || !turn) return;

    stopAudio();
    const request = requestId.current;
    activeTurn.current = { id: turn.id, end: turn.end };
    setIndex(target);
    setRemaining(0);
    setDeadline(0);
    setMessage('');
    setPhase('playing');
    element.playbackRate = speed;
    element.currentTime = turn.start;
    onStart?.();

    try {
      void Promise.resolve(element.play()).catch(() => {
        if (request === requestId.current) {
          activeTurn.current = null;
          setPhase('error');
          setMessage('No fue posible reproducir este fragmento. Revisa el MP3 original.');
        }
      });
    } catch {
      if (request === requestId.current) {
        activeTurn.current = null;
        setPhase('error');
        setMessage('No fue posible reproducir este fragmento. Revisa el MP3 original.');
      }
    }
  }, [enabled, onStart, sourceUrl, speed, stopAudio, turns]);

  // Destroy any pending playback or countdown when an editor cut changes,
  // the source file changes, or the original editing player starts.
  useLayoutEffect(() => {
    const element = audio.current;
    stopAudio();
    setIndex(0);
    setPhase('idle');
    setDeadline(0);
    setRemaining(0);
    setRepeatCount(0);
    setMessage('');
    return () => {
      stopAudio();
      if (element && audio.current !== element) element.pause();
    };
  }, [sourceUrl, segments, sourceDuration, interruptRevision, enabled, stopAudio]);

  const finishTurn = () => {
    const current = activeTurn.current;
    if (!current || current.id !== turns[index]?.id) return;
    stopAudio();
    try {
      const pause = consecutivePracticePause(turns[index].duration, multiplier, fixedSeconds);
      setRemaining(pause);
      setDeadline(Date.now() + pause * 1000);
      setPhase('practice');
    } catch {
      setPhase('error');
      setMessage('Revisa el multiplicador y la pausa fija.');
    }
  };

  useEffect(() => {
    if (!enabled || (phase !== 'practice' && phase !== 'repetition')) return;
    const revision = requestId.current;
    // Guard the deadline as a one-shot transition. Two timer ticks can arrive
    // before React commits the next phase (especially under a loaded browser).
    // Without this flag one repetition can restart audio multiple times.
    let completed = false;
    const tick = () => {
      if (completed || revision !== requestId.current) return;
      const left = Math.max(0, (deadline - Date.now()) / 1000);
      setRemaining(left);
      if (left > 0) return;
      completed = true;
      if (phase === 'repetition') {
        playTurn(index);
      } else if (autoAdvance && index < turns.length - 1) {
        playTurn(index + 1);
      } else {
        setPhase(index === turns.length - 1 ? 'complete' : 'ready');
      }
    };
    tick();
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [autoAdvance, deadline, enabled, index, phase, playTurn, turns.length]);

  const reset = () => {
    stopAudio();
    setIndex(0);
    setPhase('idle');
    setDeadline(0);
    setRemaining(0);
    setRepeatCount(0);
    setMessage('');
  };

  const requestRepetition = () => {
    if (!turns[index]) return;
    stopAudio();
    setRepeatCount(n => n + 1);
    setRemaining(4.5);
    setDeadline(Date.now() + 4500);
    setPhase('repetition');
  };

  const advance = (step: number) => {
    const nextIndex = index + step;
    if (nextIndex >= 0 && nextIndex < turns.length) playTurn(nextIndex);
  };

  const turn = turns[index];
  const canPlay = Boolean(enabled && sourceUrl && turn);
  const busy = ['playing', 'practice', 'repetition'].includes(phase);

  return (
    <section aria-label="Simulador consecutivo de prueba" className="space-y-4 rounded-2xl border border-indigo-400/25 bg-indigo-500/5 p-5">
      <div>
        <h2 className="text-lg font-bold text-[var(--foreground)]">Simulador consecutivo · vista previa</h2>
        <p className="mt-1 text-sm leading-5 text-[var(--text-secondary)]">
          Reproduce cada intervención, deja una pausa para interpretar y permite pedir repetición.
          Solo funciona en este navegador del administrador: no graba, no crea sesiones ni modifica QA.
          {editorial && ' Puedes escuchar el proyecto maestro completo; los límites de cada paquete se aplican al publicar.'}
        </p>
      </div>
      {result.error ? (
        <p role="status" className="text-sm text-[var(--theme-warning)]">{result.error}</p>
      ) : (
        <>
          {result.plan!.excludedInterpreterCount > 0 && (
            <p className="text-sm text-[var(--theme-warning)]">
              Se excluyen {result.plan!.excludedInterpreterCount} fragmentos del intérprete original de esta simulación.
              Debes quitarlos también del editor antes de exportar.
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm text-[var(--foreground)]">Pausa por duración (×)
              <select aria-label="Multiplicador de pausa" value={multiplier} onChange={e => setMultiplier(Number(e.currentTarget.value))}
                className="mt-1 w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] p-2 text-[var(--theme-control-text)]">
                <option value={0.5}>0.5×</option>
                <option value={1}>1×</option>
                <option value={1.2}>1.2×</option>
                <option value={1.25}>1.25× (original)</option>
                <option value={1.5}>1.5×</option>
                <option value={2}>2×</option>
                <option value={3}>3×</option>
              </select>
            </label>
            <label className="text-sm text-[var(--foreground)]">Segundos extra
              <select aria-label="Pausa fija" value={fixedSeconds} onChange={e => setFixedSeconds(Number(e.currentTarget.value))}
                className="mt-1 w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] p-2 text-[var(--theme-control-text)]">
                {[0, 1, 3, 5, 10, 15, 30].map(n => <option key={n} value={n}>{n} s</option>)}
              </select>
            </label>
            <label className="text-sm text-[var(--foreground)]">Velocidad de escucha
              <select aria-label="Velocidad de escucha" value={speed} onChange={e => setSpeed(Number(e.currentTarget.value))}
                className="mt-1 w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] p-2 text-[var(--theme-control-text)]">
                <option value={0.85}>0.85×</option>
                <option value={1}>1× (original)</option>
                <option value={1.15}>1.15×</option>
              </select>
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm text-[var(--foreground)]">
            <input type="checkbox" checked={autoAdvance} onChange={e => setAutoAdvance(e.currentTarget.checked)} />
            Pasar automáticamente al siguiente turno al terminar la pausa
          </label>
          <audio
            ref={audio}
            src={sourceUrl}
            preload={enabled ? "metadata" : "none"}
            onTimeUpdate={e => {
              if (activeTurn.current && e.currentTarget.currentTime >= activeTurn.current.end - 0.025) {
                finishTurn();
              }
            }}
            onEnded={event => {
              const current = activeTurn.current;
              if (!current) return;
              // timeupdate may be skipped at the physical MP3 boundary.
              // Reaching a cut ending at that boundary is normal completion,
              // not an early media failure.
              const position = event.currentTarget.currentTime;
              // The cut planner permits up to 100 ms of duration rounding
              // beyond the MP3 metadata; do not flag that valid boundary.
              const endAtSourceBoundary =
                current.end >= sourceDuration &&
                current.end <= sourceDuration + 0.1 &&
                position >= sourceDuration - 0.025;
              if (position >= current.end - 0.025 || endAtSourceBoundary) {
                finishTurn();
                return;
              }
              setMessage('El MP3 terminó antes del final seleccionado. Revisa los cortes.');
              stopAudio();
              setPhase('error');
            }}
          />
          <div className="rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-4">
            <p className="font-semibold text-[var(--foreground)]">Turno {index + 1} de {turns.length} · {turn?.title}</p>
            {turns.length > 1 && <label className="mt-2 block text-xs text-[var(--text-secondary)]">Ir a turno de simulación
              <select value={index} onChange={event => { stopAudio(); setIndex(Number(event.currentTarget.value)); setRemaining(0); setDeadline(0); setPhase('idle'); setMessage(''); }} className="mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] p-2 text-[var(--theme-control-text)]">
                {turns.map((item, position) => <option key={item.id} value={position}>{position + 1} · {item.title}</option>)}
              </select>
            </label>}
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              {timeLabel(turn?.start ?? 0)} – {timeLabel(turn?.end ?? 0)}
              {' · '}Repeticiones solicitadas: {repeatCount}
            </p>
            <p role="status" aria-live="polite" className="mt-3 text-sm font-medium text-[var(--theme-purple)]">
              {phase === 'idle' && 'Listo para practicar'}
              {phase === 'playing' && 'Escuchando intervención'}
              {phase === 'practice' && 'Tu turno para interpretar: ' + Math.ceil(remaining) + ' s'}
              {phase === 'repetition' && 'Protocolo de repetición: ' + Math.ceil(remaining) + ' s'}
              {phase === 'ready' && 'Pausa completada. Continúa al siguiente turno.'}
              {phase === 'complete' && 'Vista previa completada. Revisa los cortes antes de exportar.'}
              {phase === 'error' && message}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={() => {
                if (busy) { stopAudio(); setPhase('ready'); setRemaining(0); }
                else playTurn(phase === 'complete' ? 0 : phase === 'ready' && index < turns.length - 1 ? index + 1 : index);
              }} disabled={!canPlay}
                className="rounded-lg theme-action-primary px-4 py-2 text-sm font-semibold">
                {busy ? 'Detener simulación' : phase === 'ready' ? 'Continuar' : 'Reproducir turno'}
              </button>
              <button type="button" onClick={() => advance(-1)} disabled={!canPlay || index === 0}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--foreground)] disabled:opacity-40">Anterior</button>
              <button type="button" onClick={() => advance(1)} disabled={!canPlay || index >= turns.length - 1}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--foreground)] disabled:opacity-40">Siguiente</button>
              <button type="button" onClick={requestRepetition} disabled={!canPlay}
                className="rounded-lg border border-amber-400/30 px-3 py-2 text-sm text-[var(--theme-warning)] disabled:opacity-40">
                Pedir repetición (4,5 s)
              </button>
              <button type="button" onClick={reset} className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--foreground)]">
                Reiniciar
              </button>
            </div>
          </div>
          <p className="text-xs leading-5 text-[var(--text-secondary)]">
            La velocidad cambia solamente la escucha en esta vista previa. No modifica el archivo MP3,
            la biblioteca, las grabaciones ni las puntuaciones de QA.
          </p>
        </>
      )}
    </section>
  );
}
