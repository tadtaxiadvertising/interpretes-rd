'use client';
import { Play, Pause, RotateCcw, RotateCw } from 'lucide-react';
import { formatStudioTime as formatTime } from '@/lib/roleplay-studio/format-time';

type Props={duration:number;playhead:number;disabled:boolean;onPlay:()=>void;onPause:()=>void;onSeek:(seconds:number)=>void};
export function StudioGuidedTransport({duration,playhead,disabled,onPlay,onPause,onSeek}:Props){
  const ready=Number.isFinite(duration)&&duration>0;
  const cursor=ready&&Number.isFinite(playhead)?Math.max(0,Math.min(duration,playhead)):0;
  const locked=disabled||!ready;
  const control='theme-action-secondary inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg px-2 disabled:opacity-40';
  return <div role="group" aria-label="Transporte de la grabación" className="flex min-w-0 flex-wrap items-center gap-1.5">
    <button type="button" className={control} aria-label="Retroceder 5 segundos" disabled={locked||cursor===0} onClick={()=>onSeek(Math.max(0,cursor-5))}><RotateCcw size={16} aria-hidden="true"/><span className="text-xs">5</span></button>
    <button type="button" className={control} aria-label="Reproducir grabación original" disabled={locked} onClick={onPlay}><Play size={17} aria-hidden="true"/></button>
    <button type="button" className={control} aria-label="Pausar reproducción" disabled={!ready} onClick={onPause}><Pause size={17} aria-hidden="true"/></button>
    <button type="button" className={control} aria-label="Avanzar 5 segundos" disabled={locked||cursor===duration} onClick={()=>onSeek(Math.min(duration,cursor+5))}><RotateCw size={16} aria-hidden="true"/><span className="text-xs">5</span></button>
    <div className="flex min-w-[9rem] flex-1 items-center gap-2">
      <label className="sr-only" htmlFor="studio-guided-position">Posición en grabación</label>
      <input id="studio-guided-position" type="range" min={0} max={ready?duration:0} step="any" value={cursor} disabled={locked} aria-valuetext={formatTime(cursor)+' de '+formatTime(ready?duration:0)} onChange={e=>onSeek(Number(e.currentTarget.value))} className="min-h-11 min-w-0 flex-1 accent-[var(--theme-link)]"/>
      <span className="shrink-0 text-xs tabular-nums text-[var(--text-secondary)]">{formatTime(cursor)} / {formatTime(ready?duration:0)}</span>
    </div>
  </div>;
}
