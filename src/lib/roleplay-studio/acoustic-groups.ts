import type { TimedTranscriptCue } from './transcript';
import { parseNumberedSpeakerLabel, classifyImportedSpeaker } from './speaker-profiles';

export type AcousticInterval = { start: number; end: number; group: string };
export const RTTM_MAX_BYTES = 1_000_000;
export function cueAcousticGroup(cue: TimedTranscriptCue): string | undefined {
  return parseNumberedSpeakerLabel(cue.acousticGroup ?? cue.speaker)?.group;
}

/** Accept one recording and one channel. Anonymize all original speaker IDs. */
export function parseLocalRttm(raw: string, duration: number): AcousticInterval[] {
  if (!Number.isFinite(duration) || duration <= 0 || raw.length > RTTM_MAX_BYTES) throw new Error('Duración o tamaño RTTM no válido.');
  const lines = raw.split(/\r?\n/).map(line=>line.trim()).filter(line=>line && !line.startsWith('#'));
  if (!lines.length || lines.length > 10000) throw new Error('RTTM vacío o con demasiados intervalos.');
  let recording: string | undefined;
  let channel: string | undefined;
  const ids = new Map<string,string>();
  const intervals = lines.map(line=>{
    const fields=line.split(/\s+/);
    if (fields.length !== 10 || fields[0] !== 'SPEAKER' ||
        !/^\d+(?:\.\d+)?$/.test(fields[3]) || !/^\d+(?:\.\d+)?$/.test(fields[4]) ||
        fields[7] === '<NA>' || fields[7].length > 200) throw new Error('Formato RTTM de hablantes no válido.');
    recording ??= fields[1];
    channel ??= fields[2];
    if (recording !== fields[1] || channel !== fields[2]) throw new Error('Selecciona un RTTM de una sola grabación y canal.');
    const start=Number(fields[3]), end=start+Number(fields[4]);
    if (!Number.isFinite(end) || start<0 || end<=start || start>=duration || end>duration+0.05) throw new Error('Los tiempos RTTM no coinciden con la grabación.');
    if (!ids.has(fields[7])) {
      if (ids.size >= 20) throw new Error('Demasiados grupos acústicos en el RTTM.');
      ids.set(fields[7],'speaker '+(ids.size+1));
    }
    return {start,end:Math.min(end,duration),group:ids.get(fields[7])!};
  });
  return intervals.sort((a,b)=>a.start-b.start||a.end-b.end);
}

/** A cue gets a group only if one voice covers >=80% of it and no other
 * voice intersects for more than 50 ms. No text splitting or timing changes. */
export function alignAcousticGroups(cues: readonly TimedTranscriptCue[], intervals: readonly AcousticInterval[]) {
  const ordered=[...intervals].sort((a,b)=>a.start-b.start||a.end-b.end);
  const prefixEnd:number[]=[];
  for(const interval of ordered)prefixEnd.push(Math.max(prefixEnd.at(-1)??0,interval.end));
  let assigned=0, unresolved=0, preserved=0, visits=0;
  const result=cues.map(cue=>{
    if (cue.speaker !== null || cueAcousticGroup(cue)) {preserved++;return cue;}
    const span=cue.end-cue.start;
    if (!Number.isFinite(span)||span<=0) {unresolved++;return {...cue,acousticReview:'insufficient-coverage' as const};}
    const coverage=new Map<string,{seconds:number;lastEnd:number}>();
    let lo=0, hi=ordered.length;
    while(lo<hi){const mid=Math.floor((lo+hi)/2);if(prefixEnd[mid]<=cue.start)lo=mid+1;else hi=mid;}
    for (let i=lo;i<ordered.length;i++) {
      const interval=ordered[i];
      if (interval.start>=cue.end) break;
      if (++visits>1_000_000) throw new Error('RTTM demasiado complejo para revisión local.');
      if (interval.end<=cue.start) continue;
      const from=Math.max(cue.start,interval.start),to=Math.min(cue.end,interval.end);
      const current=coverage.get(interval.group)??{seconds:0,lastEnd:from};
      current.seconds+=Math.max(0,to-Math.max(from,current.lastEnd));
      current.lastEnd=Math.max(current.lastEnd,to);
      coverage.set(interval.group,current);
    }
    const ranked=[...coverage].sort((a,b)=>b[1].seconds-a[1].seconds);
    if ((ranked[1]?.[1].seconds??0)>0.05) {unresolved++;return {...cue,acousticReview:'multiple-groups' as const};}
    if (!ranked.length || ranked[0][1].seconds/span<0.8) {unresolved++;return {...cue,acousticReview:'insufficient-coverage' as const};}
    assigned++;
    const next={...cue,acousticGroup:ranked[0][0]};
    delete next.acousticReview;
    return next;
  });
  return {cues:result,assigned,unresolved,preserved};
}

/** Assign a human-reviewed group to an editorial role without inferring
 * spoken language, overwriting existing roles or changing its source identity. */
export function assignAcousticGroupRole(cues:readonly TimedTranscriptCue[],group:string,label:'Cliente'|'Hispanohablante'|'Intérprete') {
  const changed:number[]=[];
  const targetRole=classifyImportedSpeaker(label).speakerRole;
  if(cues.some(cue=>cueAcousticGroup(cue)===group &&
      classifyImportedSpeaker(cue.speaker).speakerRole!=='unknown' &&
      classifyImportedSpeaker(cue.speaker).speakerRole!==targetRole))return {cues:[...cues],changed};
  const result=cues.map((cue,index)=>{
    if(cue.acousticReview || cueAcousticGroup(cue)!==group || classifyImportedSpeaker(cue.speaker).speakerRole!=='unknown')return cue;
    const language=classifyImportedSpeaker(cue.speaker).language;
    changed.push(index);
    return {...cue,acousticGroup:group,speaker:language==='unknown'?label:label+' ('+language+')'};
  });
  return {cues:result,changed};
}

/** Only selected, non-excluded cues can block application. No selection is changed. */
export function pendingAcousticSelection(cues:readonly TimedTranscriptCue[],indices:readonly number[],excludeInterpreter:boolean):number[] {
  return [...new Set(indices)].filter(index=>Number.isSafeInteger(index)&&index>=0&&index<cues.length&&Boolean(cues[index].acousticReview)&&(!excludeInterpreter||classifyImportedSpeaker(cues[index].speaker).speakerRole!=='interpreter')).sort((a,b)=>a-b);
}
