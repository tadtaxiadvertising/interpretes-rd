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

  useEffect(() => {
    const audio = group.current?.querySelector<HTMLAudioElement>('audio[data-scenario-index="' + index + '"]');
    audioRef.current = audio ?? null;
    setMessage('');
    if (!enabled || !audio) {
      setTiming(EMPTY);
      return;
    }
    const sync = () => {
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      const position = duration && Number.isFinite(audio.currentTime) ? Math.max(0, Math.min(duration, audio.currentTime)) : 0;
      setTiming(previous => previous.duration === duration && previous.position === position ? previous : { duration, position });
    };
    const reset = () => setTiming(EMPTY);
    const events = ['loadedmetadata', 'durationchange', 'timeupdate', 'seeking', 'seeked', 'play', 'pause', 'ended'];
    for (const event of events) audio.addEventListener(event, sync);
    for (const event of ['emptied', 'loadstart', 'error']) audio.addEventListener(event, reset);
    sync();
    return () => {
      for (const event of events) audio.removeEventListener(event, sync);
      for (const event of ['emptied', 'loadstart', 'error']) audio.removeEventListener(event, reset);
      audioRef.current = null;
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
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-xs tabular-nums text-[var(--text-secondary)]">
        <span>{ready ? formatTime(timing.position) : '—:—'}</span>
        <span>{ready ? 'Restante −' + formatTime(timing.duration - timing.position) : 'Duración pendiente'}</span>
        <span>{ready ? formatTime(timing.duration) : '—:—'}</span>
      </div>
      <input type="range" aria-label="Posición de reproducción" aria-valuetext={ready ? formatTime(timing.position) + ' de ' + formatTime(timing.duration) : 'Duración no disponible'}
        min={0} max={ready ? timing.duration : 1} step="any" value={ready ? timing.position : 0} disabled={!ready}
        onChange={event => seek(event.target.value)}
        className="block h-11 w-full cursor-pointer accent-[var(--theme-link)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-focus)]" />
      {message && <p role="alert" className="text-xs text-[var(--theme-warning)]">{message}</p>}
    </div>
  );
}
