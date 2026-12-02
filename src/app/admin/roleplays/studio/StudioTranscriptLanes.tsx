'use client';

import { useMemo } from 'react';
import { classifyImportedSpeaker, studioEditorialProfile } from '@/lib/roleplay-studio/speaker-profiles';
import { formatStudioTime } from '@/lib/roleplay-studio/format-time';
import type { TimedTranscriptCue } from '@/lib/roleplay-studio/transcript';

const lanes = [
  { id: 'doctor', label: 'Cliente', color: '#1554a8' },
  { id: 'patient', label: 'Hispanohablante', color: '#047857' },
  { id: 'interpreter', label: 'Intérprete original', color: '#c2410c' },
  { id: 'unknown', label: 'Sin identificar', color: '#475569' },
] as const;
type Lane = typeof lanes[number]['id'];
const role = (cue: TimedTranscriptCue): Lane =>
  studioEditorialProfile(classifyImportedSpeaker(cue.speaker).speakerRole)?.role ?? 'unknown';

type Props = {
  cues: readonly TimedTranscriptCue[];
  visible: readonly { cue: TimedTranscriptCue; index: number }[];
  chosen: readonly number[];
  activeIndex: number;
  playhead: number;
  duration: number;
  onListen: (cue: TimedTranscriptCue, index: number) => void;
};

/** Reference cues only: no audio separation, no inferred identity, no writes. */
export default function StudioTranscriptLanes({ cues, visible, chosen, activeIndex, playhead, duration, onListen }: Props) {
  const counts = useMemo(() => {
    const result: Record<Lane, { total: number; selected: number }> = {
      doctor: {total:0,selected:0}, patient: {total:0,selected:0},
      interpreter: {total:0,selected:0}, unknown: {total:0,selected:0},
    };
    const selected = new Set(chosen);
    cues.forEach((cue,index) => {
      const count = result[role(cue)];
      count.total++;
      if (selected.has(index)) count.selected++;
    });
    return result;
  }, [cues,chosen]);
  const selected = useMemo(() => new Set(chosen), [chosen]);
  // Only the current review page is rendered (at most 60 cuts).
  const windowStart = visible.length ? Math.max(0, Math.min(...visible.map(({cue})=>cue.start))) : 0;
  const windowEnd = visible.length ? Math.min(duration, Math.max(...visible.map(({cue})=>cue.end))) : duration;
  const span = Math.max(0.1, windowEnd - windowStart);
  const cursor = (playhead - windowStart) / span * 100;
  return <section aria-label="Pistas de revisión de hablantes" className="min-w-0 space-y-3 rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] p-3">
    <div>
      <h3 className="text-sm font-semibold">Revisión por hablantes</h3>
      <p className="mt-1 text-xs text-[var(--text-secondary)]">Perfiles editoriales, no voces aisladas. Pulsa un corte para escucharlo. Las pistas representan solo los turnos de la página y filtros actuales; los recuentos corresponden a toda la transcripción cargada.</p>
    </div>
    <div className="flex flex-wrap justify-between gap-2 text-xs tabular-nums text-[var(--text-secondary)]">
      <span>{formatStudioTime(windowStart)}–{formatStudioTime(windowEnd)}</span>
      <span>{visible.length} turnos en esta página · {chosen.length} seleccionados en total</span>
    </div>
    {lanes.map(lane=><div key={lane.id} className="grid min-w-0 gap-1 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-center">
      <div className="min-w-0 text-xs">
        <div className="flex items-center gap-2"><span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{backgroundColor:lane.color}}/><span className="font-semibold">{lane.label}</span></div>
        <p className="text-[var(--text-secondary)]">{counts[lane.id].selected}/{counts[lane.id].total} seleccionados</p>
      </div>
      <div role="group" aria-label={'Pista: '+lane.label} className="relative h-12 overflow-hidden rounded-md border border-[var(--border)] bg-[var(--theme-surface-muted)]">
        {visible.filter(({cue})=>role(cue)===lane.id).map(({cue,index})=>{
          const left = Math.max(0,(cue.start-windowStart)/span*100);
          const width = Math.max(0,Math.min(100-left,(Math.min(cue.end,windowEnd)-cue.start)/span*100));
          if (!width) return null;
          const playing = activeIndex === index;
          return <button key={index} type="button" aria-label={'Escuchar pista, turno '+(index+1)} aria-pressed={playing}
            title={'Turno '+(index+1)+' · '+formatStudioTime(cue.start)+'–'+formatStudioTime(cue.end)+(selected.has(index)?' · seleccionado':' · no seleccionado')}
            onClick={()=>onListen(cue,index)}
            className="absolute inset-y-1 min-w-1 truncate rounded border px-0.5 text-xs font-semibold text-white focus-visible:z-20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]"
            style={{left:left+'%',width:width+'%',backgroundColor:lane.color,opacity:selected.has(index)||playing?1:0.55,zIndex:playing?10:undefined}}>
            <span aria-hidden="true">{index+1}</span>
          </button>;
        })}
        {cursor>=0&&cursor<=100&&<span aria-hidden="true" className="pointer-events-none absolute inset-y-0 z-30 w-px bg-white shadow-[0_0_0_1px_#111827]" style={{left:cursor+'%'}}/>}
      </div>
    </div>)}
    {!visible.length&&<p className="text-xs text-[var(--text-secondary)]">No hay turnos en la vista actual. Restablece los filtros para continuar.</p>}
  </section>;
}
