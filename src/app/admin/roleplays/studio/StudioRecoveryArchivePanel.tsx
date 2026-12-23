'use client';

import { useEffect, useRef, useState } from 'react';
import { fingerprintLocalMedia } from '@/lib/roleplay-studio/long-media';
import { openStudioRecovery } from '@/lib/roleplay-studio/recovery';
import { normalizeRecoveryCandidate, STUDIO_RECOVERY_CANDIDATE_KEY, type SourceIdentity } from '@/lib/roleplay-studio/recovery-migration-candidate';
import { removeReviewedRecoveryCandidate, removeRecoveryCandidateForPrivacy, restoreRecoveryArchive, STUDIO_RECOVERY_ARCHIVE_MAX_BYTES } from '@/lib/roleplay-studio/recovery-archive';

type Props = {
  audio: File|null;
  duration: number;
  disabled: boolean;
  candidateAvailable: boolean;
  onChanged: () => void;
  download: (blob: Blob, name: string) => void;
};
type Review = {source:SourceIdentity; raw:string; normalized:string; cuts:number; receipts:number};
const messages={
  saved:'Operación completada.',
  occupied:'Ya existe un respaldo protegido. No se ha sobrescrito.',
  changed:'El respaldo cambió. Revisa de nuevo; no se ha eliminado.',
  invalid:'El archivo no corresponde al respaldo revisado.',
  busy:'Otra pestaña utiliza el respaldo protegido. Inténtalo de nuevo.',
  unsupported:'El navegador no admite la reserva exclusiva.',
  cancelled:'Operación cancelada porque cambió el estado del editor.',
};

export default function StudioRecoveryArchivePanel({audio,duration,disabled,candidateAvailable,onChanged,download}:Props){
  const [review,setReview]=useState<Review|null>(null);
  const [archive,setArchive]=useState<Review|null>(null);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  const [privacyReview,setPrivacyReview]=useState<string|null>(null);
  const [privacyConsent,setPrivacyConsent]=useState(false);
  const epoch=useRef(0);
  const inFlight=useRef(false);
  const mounted=useRef(false);
  const latest=useRef({audio,duration,disabled});
  latest.current={audio,duration,disabled};
  useEffect(()=>{
    epoch.current+=1;setReview(null);setArchive(null);setPrivacyReview(null);setPrivacyConsent(false);
  },[audio,duration,disabled,candidateAvailable]);
  useEffect(()=>{
    mounted.current=true;
    const invalidate=()=>{epoch.current+=1;setReview(null);setArchive(null);setPrivacyReview(null);setPrivacyConsent(false);};
    const changed=(event:StorageEvent)=>{
      if(event.key===null||event.key===STUDIO_RECOVERY_CANDIDATE_KEY)invalidate();
    };
    window.addEventListener('storage',changed);
    window.addEventListener('pagehide',invalidate);
    return ()=>{mounted.current=false;epoch.current+=1;window.removeEventListener('storage',changed);window.removeEventListener('pagehide',invalidate);};
  },[]);
  async function run(operation:(source:SourceIdentity,stillCurrent:()=>boolean)=>Promise<void>){
    if(!audio||!duration||disabled||inFlight.current)return;
    const revision=epoch.current;
    const stillCurrent=()=>mounted.current&&epoch.current===revision&&latest.current.audio===audio&&latest.current.duration===duration&&!latest.current.disabled;
    inFlight.current=true;setBusy(true);
    try{
      const fingerprint=await fingerprintLocalMedia(audio);
      if(!stillCurrent())return;
      await operation({size:audio.size,fingerprint,duration},stillCurrent);
    }catch{if(stillCurrent())setStatus('No se pudo completar la operación. No elimines el respaldo sin una copia verificada.');}
    finally{inFlight.current=false;if(mounted.current)setBusy(false);}
  }
  function checked(raw:string,source:SourceIdentity):Review{
    const saved=openStudioRecovery(raw,source.size,source.fingerprint,source.duration);
    return {source,raw,normalized:normalizeRecoveryCandidate(raw,source),cuts:saved.segments.length,receipts:saved.production.length};
  }
  function inspect(){
    setReview(null);setArchive(null);
    void run(async(source)=>{
      const raw=localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY);
      if(!raw)throw new Error('missing');
      setReview(checked(raw,source));
      setStatus('Respaldo protegido verificado. Conserva una copia antes de eliminarlo.');
    });
  }
  function exportReviewed(){
    if(!review||disabled||busy)return;
    try{
      if(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)!==review.raw){setReview(null);setArchive(null);setStatus(messages.changed);return;}
      download(new Blob([review.normalized],{type:'application/json'}),'audio-studio-recuperacion-v2.json');
      setStatus('Descarga solicitada. Selecciona el archivo guardado para verificar la copia. El respaldo local sigue intacto.');
    }catch{setStatus('No se pudo iniciar la descarga. El respaldo local se conserva.');}
  }
  function readArchive(file:File){
    setArchive(null);
    if(file.size<1||file.size>STUDIO_RECOVERY_ARCHIVE_MAX_BYTES){setStatus('El archivo de recuperación no tiene un tamaño válido.');return;}
    void run(async(source,stillCurrent)=>{
      const raw=await file.text();
      if(!stillCurrent())return;
      const verified=checked(raw,source);
      setArchive(verified);
      setStatus('Archivo compatible con la grabación seleccionada. Comprueba la acción antes de continuar.');
    });
  }
  function remove(){
    if(!review||!archive||review.normalized!==archive.normalized||disabled||busy)return;
    if(!window.confirm('¿Eliminar únicamente el respaldo protegido V2? Conserva el archivo verificado y la grabación original en un lugar seguro. El respaldo V1 no se modificará.'))return;
    const reviewed=review,verified=archive;
    void run(async(source,stillCurrent)=>{
      const result=await removeReviewedRecoveryCandidate(reviewed.raw,source,verified.raw,stillCurrent);
      if(!stillCurrent())return;
      setStatus(result==='saved'?'Respaldo protegido eliminado. El archivo externo y V1 no se han modificado.':messages[result]);
      if(result==='saved'||result==='changed'){setReview(null);setArchive(null);onChanged();}
    });
  }
  function restore(){
    if(!archive||disabled||busy||candidateAvailable)return;
    if(!window.confirm('¿Importar este archivo al almacenamiento protegido vacío? No se abrirá el proyecto automáticamente.'))return;
    const verified=archive;
    void run(async(source,stillCurrent)=>{
      const result=await restoreRecoveryArchive(verified.raw,source,stillCurrent);
      if(!stillCurrent())return;
      setStatus(result==='saved'?'Archivo importado. Usa «Recuperar respaldo local» para abrirlo.':messages[result]);
      if(result==='saved'||result==='occupied'){setArchive(null);onChanged();}
    });
  }
  function reviewPrivacyRemoval(){
    if(disabled||inFlight.current)return;
    try{
      const raw=localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY);
      setPrivacyReview(raw);setPrivacyConsent(false);
      if(raw===null){setStatus('No hay respaldo protegido que eliminar.');onChanged();}
      else setStatus('Revisión de privacidad iniciada. No se ha eliminado nada.');
    }catch{setStatus('No se pudo consultar el almacenamiento protegido.');}
  }
  async function removeForPrivacy(){
    if(privacyReview===null||!privacyConsent||disabled||inFlight.current)return;
    const reviewed=privacyReview;
    const revision=epoch.current;
    if(!window.confirm('¿Eliminar V2 sin verificar una copia recuperable? Esta pérdida puede ser irreversible. V1, archivos externos y sesiones publicadas no se eliminarán.'))return;
    const stillCurrent=()=>mounted.current&&epoch.current===revision&&!latest.current.disabled;
    inFlight.current=true;setBusy(true);
    try{
      const result=await removeRecoveryCandidateForPrivacy(reviewed,stillCurrent);
      if(!stillCurrent())return;
      setStatus(result==='saved'?'Respaldo protegido eliminado por privacidad. V1 permanece intacto.':messages[result]);
      if(result==='saved'||result==='changed'){setPrivacyReview(null);setPrivacyConsent(false);onChanged();}
    }catch{if(stillCurrent())setStatus('No se pudo eliminar el respaldo protegido.');}
    finally{inFlight.current=false;if(mounted.current)setBusy(false);}
  }
  const blocked=disabled||busy||!audio||!duration;
  return <section aria-label="Archivo de recuperación protegido" className="space-y-2 rounded-lg border border-[var(--border)] p-3">
    <h3 className="text-sm font-semibold">Conservar y gestionar V2</h3>
    <p className="text-xs text-[var(--text-secondary)]">El JSON contiene datos editoriales y recibos, no audio. Guárdalo en un lugar de confianza. Para eliminar V2, pausa el guardado, revisa el respaldo y selecciona una copia equivalente guardada. La importación solo admite una ranura vacía.</p>
    {candidateAvailable&&<button type="button" disabled={blocked} onClick={inspect} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">Revisar respaldo protegido</button>}
    {review&&!disabled&&<div className="space-y-2">
      <p className="text-xs">{review.cuts} cortes · {review.receipts} recibos</p>
      <button type="button" disabled={blocked} onClick={exportReviewed} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">Descargar archivo de recuperación</button>
    </div>}
    {(!candidateAvailable||review)&&<label className="block text-xs font-medium">Archivo de recuperación JSON
      <input type="file" accept=".json,application/json" disabled={blocked} className="mt-1 block min-h-11 w-full text-xs" onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)readArchive(file);}}/>
    </label>}
    {archive&&!disabled&&<div className="space-y-2">
      <p className="text-xs">{archive.cuts} cortes · {archive.receipts} recibos en el archivo verificado</p>
      {review&&candidateAvailable&&<><p className="text-xs">{review.normalized===archive.normalized?'La copia coincide con el respaldo revisado.':'La copia no coincide; no se permite eliminar.'}</p>
      <button type="button" disabled={blocked||review.normalized!==archive.normalized} onClick={remove} className="min-h-11 rounded-lg border border-[var(--border)] px-3 py-2 text-xs text-[var(--theme-danger)] disabled:opacity-50">Eliminar solo respaldo protegido V2</button></>}
      {!candidateAvailable&&<button type="button" disabled={blocked} onClick={restore} className="theme-action-primary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">Importar archivo al respaldo protegido</button>}
    </div>}
    {candidateAvailable&&<details className="space-y-2 rounded-lg border border-[var(--border)] p-2" onToggle={event=>{if(!event.currentTarget.open){epoch.current+=1;setPrivacyReview(null);setPrivacyConsent(false);}}}>
      <summary className="cursor-pointer text-xs font-semibold text-[var(--text-secondary)]">Eliminación excepcional por privacidad</summary>
      <p className="text-xs text-[var(--text-secondary)]">Úsala si no tienes la grabación original, el respaldo está dañado o necesitas eliminar los datos sin conservar una copia. No podrás recuperar V2 sin otro archivo válido. Esto no elimina V1, archivos descargados, datos del servidor ni sesiones publicadas.</p>
      <button type="button" disabled={disabled||busy} onClick={reviewPrivacyRemoval} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">Revisar eliminación por privacidad</button>
      {privacyReview!==null&&!disabled&&<div className="space-y-2">
        <label className="flex min-h-11 items-start gap-2 text-xs"><input type="checkbox" className="mt-1" disabled={busy} checked={privacyConsent} onChange={event=>setPrivacyConsent(event.currentTarget.checked)}/>Entiendo que puedo perder definitivamente el respaldo V2 sin una copia recuperable.</label>
        <button type="button" disabled={!privacyConsent||busy} onClick={()=>void removeForPrivacy()} className="min-h-11 rounded-lg border border-[var(--border)] px-3 py-2 text-xs text-[var(--theme-danger)] disabled:opacity-50">Eliminar V2 sin copia verificada</button>
        <button type="button" disabled={busy} onClick={()=>{setPrivacyReview(null);setPrivacyConsent(false);setStatus('Eliminación excepcional cancelada.');}} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">Cancelar eliminación excepcional</button>
      </div>}
    </details>}
    {status&&<p role="status" aria-label="Estado del archivo de recuperación" className="text-xs text-[var(--text-secondary)]">{status}</p>}
  </section>;
}
