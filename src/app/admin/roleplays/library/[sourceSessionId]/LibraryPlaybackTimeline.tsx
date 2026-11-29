'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';

type Timing = { duration: number; position: number };
const EMPTY: Timing = { duration: 0, position: 0 };

function formatTime(seconds: number) {
  const total = Math.floor(Math.max(0, seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const remainder = String(total % 60).padStart(2, '0');
  return hours ? hours + ':' + String(minutes).padStart(2, '0') + ':' + remainder : minutes + ':' + remainder;
}

/** Observe only the selected native player. Do not preload, start playback,
 * persist timing or re-render the entire review on each timeupdate. */
export default function LibraryPlaybackTimeline({ group, index, enabled, onSeekEnd }: {
  group: RefObject<HTMLElement | null>;
  index: number;
  enabled: boolean;
  onSeekEnd: () => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [timing, setTiming] = useState<Timing>(EMPTY);
  const [message, setMessage] = useState('');
  const [draftPosition, setDraftPosition] = useState<number | null>(null);
  const drag = useRef<{ pointerId: number; position: number } | null>(null);

  useEffect(() => {
    const audio = group.current?.querySelector<HTMLAudioElement>('audio[data-scenario-index="' + index + '"]');
    audioRef.current = audio ?? null;
    setMessage('');
    drag.current = null;
    setDraftPosition(null);
    if (!enabled || !audio) {
      setTiming(EMPTY);
      return;
    }
    const sync = () => {
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      const position = duration && Number.isFinite(audio.currentTime) ? Math.max(0, Math.min(duration, audio.currentTime)) : 0;
      setTiming(previous => previous.duration === duration && previous.position === position ? previous : { duration, position });
    };
    const reset = () => {
      drag.current = null;
      setDraftPosition(null);
      setTiming(EMPTY);
    };
    const events = ['loadedmetadata', 'durationchange', 'timeupdate', 'seeking', 'seeked', 'play', 'pause', 'ended'];
    for (const event of events) audio.addEventListener(event, sync);
    for (const event of ['emptied', 'loadstart', 'error']) audio.addEventListener(event, reset);
    sync();
    return () => {
      for (const event of events) audio.removeEventListener(event, sync);
      for (const event of ['emptied', 'loadstart', 'error']) audio.removeEventListener(event, reset);
      audioRef.current = null;
      drag.current = null;
    };
  }, [enabled, group, index]);

  const seek = (value: string) => {
    const audio = audioRef.current;
    const seconds = Number(value);
    if (!enabled || !audio || !Number.isFinite(seconds) ||
        !Number.isFinite(audio.duration) || audio.duration <= 0 || !timing.duration) return;
    const position = Math.max(0, Math.min(audio.duration, seconds));
    try {
      // Seeking to the end must not unexpectedly start the next scenario.
      if (position >= audio.duration) onSeekEnd();
      audio.currentTime = position;
      setTiming({ duration: audio.duration, position: audio.currentTime });
      setMessage('');
    } catch {
      setMessage('No se pudo cambiar la posición. Usa los controles del audio.');
    }
  };
  const ready = enabled && timing.duration > 0;
  const displayedPosition = ready ? Math.max(0, Math.min(timing.duration, draftPosition ?? timing.position)) : 0;
  const cancelDrag = () => {
    drag.current = null;
    setDraftPosition(null);
  };
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-xs tabular-nums text-[var(--text-secondary)]">
        <span>{ready ? formatTime(displayedPosition) : '—:—'}</span>
        <span>{ready ? 'Restante −' + formatTime(timing.duration - displayedPosition) : 'Duración pendiente'}</span>
        <span>{ready ? formatTime(timing.duration) : '—:—'}</span>
      </div>
      <input type="range" aria-label="Posición de reproducción" aria-valuetext={ready ? formatTime(displayedPosition) + ' de ' + formatTime(timing.duration) : 'Duración no disponible'}
        min={0} max={ready ? timing.duration : 1} step="any" value={displayedPosition} disabled={!ready}
        onPointerDown={event => {
          if (!ready || event.button !== 0 || !event.isPrimary) return;
          drag.current = { pointerId: event.pointerId, position: displayedPosition };
          setDraftPosition(displayedPosition);
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Native range still works without capture. */ }
        }}
        onChange={event => {
          const value = Number(event.target.value);
          if (!ready || !Number.isFinite(value)) return;
          if (drag.current) {
            drag.current.position = Math.max(0, Math.min(timing.duration, value));
            setDraftPosition(drag.current.position);
          } else {
            seek(event.target.value);
          }
        }}
        onPointerUp={event => {
          if (drag.current?.pointerId !== event.pointerId) return;
          const position = drag.current.position;
          cancelDrag();
          seek(String(position));
        }}
        onPointerCancel={event => { if (drag.current?.pointerId === event.pointerId) cancelDrag(); }}
        onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) cancelDrag(); }}
        onBlur={cancelDrag}
        onKeyDown={() => { if (drag.current) cancelDrag(); }}
        className="block h-11 w-full cursor-pointer accent-[var(--theme-link)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-focus)]" />
      {draftPosition !== null && ready && <p className="text-xs text-[var(--text-secondary)]">Suelta el control para cambiar la posición.</p>}
      {message && <p role="alert" className="text-xs text-[var(--theme-warning)]">{message}</p>}
    </div>
  );
}
