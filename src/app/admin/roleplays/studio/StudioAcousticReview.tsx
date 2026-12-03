'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { alignAcousticGroups, cueAcousticGroup, parseLocalRttm, RTTM_MAX_BYTES } from '@/lib/roleplay-studio/acoustic-groups';
import { classifyImportedSpeaker } from '@/lib/roleplay-studio/speaker-profiles';
import type { TimedTranscriptCue } from '@/lib/roleplay-studio/transcript';

type Props={cues:TimedTranscriptCue[];duration:number;getRevision:()=>number;
  onApply:(cues:TimedTranscriptCue[],revision:number)=>void;
  onAssign:(group:string,label:'Cliente'|'Hispanohablante'|'Intérprete')=>void;
  onListen:(cue:TimedTranscriptCue,index:number)=>void};
export default function StudioAcousticReview({cues,duration,getRevision,onApply,onAssign,onListen}:Props){
  const [notice,setNotice]=useState('');
  const [proposal,setProposal]=useState<(ReturnType<typeof alignAcousticGroups>&{revision:number;source:TimedTranscriptCue[]})|null>(null);
  const read=useRef(0);
  useEffect(()=>()=>{read.current++;},[]);
  const groups=useMemo(()=>{
    const result=new Map<string,{indices:number[];pending:number;roles:Set<string>}>();
    cues.forEach((cue,index)=>{
      const group=cueAcousticGroup(cue);if(!group)return;
      const entry=result.get(group)??{indices:[],pending:0,roles:new Set<string>()};
      entry.indices.push(index);
      const role=classifyImportedSpeaker(cue.speaker).speakerRole;
      if(role==='unknown')entry.pending++;else entry.roles.add(role);
      result.set(group,entry);
    });
    return [...result];
  },[cues]);
  const current=proposal?.source===cues&&proposal.revision===getRevision()?proposal:null;
  async function load(file:File){
    const token=++read.current,revision=getRevision();
    setProposal(null);setNotice('');
    if(cues.some(cue=>cueAcousticGroup(cue)||cue.acousticReview)){setNotice('Esta transcripción ya contiene grupos de origen. No se mezclarán grupos de distintas diarizaciones.');return;}
    if(!/\.rttm$/i.test(file.name)||file.size<1||file.size>RTTM_MAX_BYTES){setNotice('Selecciona un RTTM de hasta 1 MB.');return;}
    try{
      const raw=await file.text();
      if(read.current!==token||getRevision()!==revision)return;
      const result=alignAcousticGroups(cues,parseLocalRttm(raw,duration));
      setProposal({...result,revision,source:cues});
    }catch{if(read.current===token&&getRevision()===revision)setNotice('RTTM no válido o incompatible con la duración de la grabación.');}
  }
  return <details className="rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] p-3">
    <summary className="cursor-pointer text-sm font-semibold">Grupos de voz · diarización local (RTTM)</summary>
    <p className="mt-2 text-xs text-[var(--text-secondary)]">Importa intervalos producidos por un motor de diarización externo ejecutado localmente. Studio no ejecuta ese modelo todavía. Usa únicamente el RTTM de esta misma grabación; la duración no acredita su identidad.</p>
    <label className="mt-2 block text-xs font-semibold">Importar grupos acústicos (.rttm)
      <input type="file" accept=".rttm,text/plain" className="mt-1 block min-h-11 w-full text-xs"
        onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void load(file);}}/>
    </label>
    {notice&&<p role="status" className="text-xs text-[var(--theme-warning)]">{notice}</p>}
    {current&&<div className="mt-2 space-y-2 rounded-lg border border-[var(--border)] p-2">
      <p className="text-xs">{current.assigned} turnos con grupo propuesto · {current.unresolved} sin grupo fiable · {current.preserved} etiquetas conservadas.</p>
      <button type="button" disabled={!current.assigned&&!current.unresolved} className="theme-action-primary min-h-11 rounded-lg px-3 text-xs font-semibold"
        onClick={()=>{if(window.confirm('Confirmo que el RTTM procede de esta misma grabación. ¿Aplicar los grupos propuestos y marcar los turnos dudosos para revisión, sin modificar audio, texto ni tiempos?')){onApply(current.cues,current.revision);setProposal(null);}}}>Aplicar grupos revisables</button>
    </div>}
    {groups.map(([group,entry])=><div key={group} className="mt-2 space-y-2 rounded-lg border border-[var(--border)] p-2">
      <p className="text-xs font-semibold">{group} · {entry.indices.length} turnos · {entry.pending} sin perfil</p>
      <div className="flex flex-wrap gap-1">
        {entry.indices.slice(0,3).map(index=><button type="button" key={index} onClick={()=>onListen(cues[index],index)} className="theme-action-secondary min-h-11 rounded-md px-2 text-xs">Escuchar turno {index+1}</button>)}
      </div>
      <div className="flex flex-wrap gap-1">
        {(['Cliente','Hispanohablante','Intérprete'] as const).map(label=><button key={label} type="button" disabled={!entry.pending||[...entry.roles].some(role=>role!==classifyImportedSpeaker(label).speakerRole)} className="theme-action-secondary min-h-11 rounded-md px-2 text-xs"
          onClick={()=>{if(window.confirm('¿Asignar '+label+' a los '+entry.pending+' turnos sin perfil de '+group+'? No se inferirá el idioma.'))onAssign(group,label);}}>Asignar {label} al grupo</button>)}
      </div>
    </div>)}
  </details>;
}
