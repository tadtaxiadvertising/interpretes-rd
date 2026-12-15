'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { STUDIO_RECOVERY_KEY, openStudioRecovery } from '@/lib/roleplay-studio/recovery';
import { fingerprintLocalMedia } from '@/lib/roleplay-studio/long-media';
import { importLegacyRecoveryCandidate, STUDIO_RECOVERY_CANDIDATE_KEY } from '@/lib/roleplay-studio/recovery-migration-candidate';

type Props = {
  audio: File | null;
  duration: number;
  disabled: boolean;
  candidateAvailable: boolean;
  onCopied: () => void;
};
type Review = {
  audio: File; duration: number; raw: string; fingerprint: string;
  cuts: number; confirmed: number; excluded: number; receipts: number;
};

// Mounted only in the isolated candidate editor. No automatic import or
// recovery, no display of raw backup content, no deletion of either slot.
export default function StudioRecoveryMigrationPanel({audio,duration,disabled,candidateAvailable,onCopied}: Props) {
  const [availability,setAvailability]=useState<{legacy:boolean;candidate:boolean}|null>(null);
  const [review,setReview]=useState<Review|null>(null);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  const inFlight=useRef(false);
  const mounted=useRef(false);
  const current=useRef({audio,duration,disabled});
  current.current={audio,duration,disabled};
  const refresh=useCallback(()=>{
    try {
      setAvailability({legacy:localStorage.getItem(STUDIO_RECOVERY_KEY)!==null,
        candidate:localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)!==null});
    } catch {setAvailability(null);}
  },[]);
  useEffect(refresh,[refresh,candidateAvailable]);
  useEffect(()=>{
    mounted.current=true;
    const changed=(event:StorageEvent)=>{
      if(event.key!==null && event.key!==STUDIO_RECOVERY_KEY && event.key!==STUDIO_RECOVERY_CANDIDATE_KEY)return;
      refresh();
    };
    window.addEventListener('storage',changed);
    return ()=>{mounted.current=false;window.removeEventListener('storage',changed);};
  },[refresh]);
  const validReview=review && review.audio===audio && review.duration===duration ? review:null;
  const inspect=async()=>{
    if(!audio || !duration || disabled || inFlight.current)return;
    inFlight.current=true;setBusy(true);setReview(null);setStatus('Verificando la grabación con el respaldo anterior…');
    try {
      const raw=localStorage.getItem(STUDIO_RECOVERY_KEY);
      if(!raw)throw new Error('missing');
      const fingerprint=await fingerprintLocalMedia(audio);
      if(!mounted.current)return;
      if(current.current.audio!==audio || current.current.duration!==duration || current.current.disabled){
        setStatus('La grabación o el estado del editor cambió. Revisa de nuevo.');return;
      }
      if(localStorage.getItem(STUDIO_RECOVERY_KEY)!==raw) {
        setStatus('El respaldo anterior cambió. Revisa de nuevo.');return;
      }
      const saved=openStudioRecovery(raw,audio.size,fingerprint,duration);
      setReview({audio,duration,raw,fingerprint,cuts:saved.segments.length,confirmed:saved.confirmed.size,
        excluded:saved.excluded.length,receipts:saved.production.length});
      setStatus('Grabación compatible. Revisa el resumen antes de copiar.');
    } catch {if(mounted.current)setStatus('No se pudo verificar el respaldo anterior con esta grabación. No se ha copiado nada.');}
    finally {inFlight.current=false;if(mounted.current){setBusy(false);refresh();}}
  };
  const copy=async()=>{
    if(!validReview || disabled || inFlight.current || !availability?.legacy || availability.candidate)return;
    if(!window.confirm('¿Copiar el respaldo anterior revisado al almacenamiento protegido? Se conservarán el original y el proyecto abierto. No se sincronizarán las dos copias.'))return;
    inFlight.current=true;setBusy(true);
    const reviewed=validReview;
    try {
      const result=await importLegacyRecoveryCandidate(reviewed.raw,{size:reviewed.audio.size,fingerprint:reviewed.fingerprint,duration:reviewed.duration});
      if(!mounted.current)return;
      const messages={copied:'Copia creada. Para abrirla, usa «Recuperar respaldo local». El respaldo anterior se conserva.',
        occupied:'Ya existe un respaldo protegido. No se ha sobrescrito.',
        'legacy-changed':'El respaldo anterior cambió. Revisa de nuevo.',
        invalid:'La copia no es compatible con la grabación.',
        busy:'Otra pestaña utiliza el almacenamiento protegido. Inténtalo de nuevo.',
        unsupported:'El navegador no admite la reserva exclusiva. No se ha copiado nada.'};
      setStatus(messages[result.status]);
      if(result.status==='copied'){setReview(null);onCopied();}
      else if(result.status==='legacy-changed'||result.status==='invalid'||result.status==='occupied')setReview(null);
    } catch {if(mounted.current)setStatus('No se pudo copiar el respaldo. Se conserva el original; comprueba el almacenamiento disponible.');}
    finally {inFlight.current=false;if(mounted.current){setBusy(false);refresh();}}
  };
  return <section aria-label="Gestión experimental de respaldos" className="space-y-3 rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-surface-muted)] p-3">
    <h3 className="text-sm font-semibold text-[var(--foreground)]">Respaldos independientes · prueba experimental</h3>
    <p className="text-xs text-[var(--text-secondary)]">Las copias no se sincronizan. Recuperar el respaldo protegido requiere la grabación original. No se copia audio; usa solo un equipo de confianza.</p>
    <div className="grid gap-2 sm:grid-cols-2">
      <div className="rounded-lg border border-[var(--border)] p-2"><h4 className="text-sm font-medium">Anterior (V1)</h4><p className="text-xs text-[var(--text-secondary)]">{availability===null?'No comprobado':availability.legacy?'Disponible':'Sin respaldo'}</p></div>
      <div className="rounded-lg border border-[var(--border)] p-2"><h4 className="text-sm font-medium">Protegido (V2)</h4><p className="text-xs text-[var(--text-secondary)]">{availability===null?'No comprobado':availability.candidate?'Disponible':'Sin respaldo'}</p></div>
    </div>
    {availability?.legacy && !availability.candidate && <button type="button" disabled={!audio||!duration||disabled||busy} onClick={()=>void inspect()} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">Revisar respaldo anterior</button>}
    {validReview && !availability?.candidate && <div aria-label="Resumen de respaldo anterior" role="region" className="space-y-2 rounded-lg border border-[var(--border)] p-2">
      <p className="text-sm font-medium">Grabación compatible</p>
      <p className="text-xs text-[var(--text-secondary)]">{validReview.cuts} cortes · {validReview.confirmed} confirmados · {validReview.excluded} excluidos · {validReview.receipts} recibos de producción</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={disabled||busy||!availability?.legacy} onClick={()=>void copy()} className="theme-action-primary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">Copiar al respaldo protegido</button>
        <button type="button" disabled={busy} onClick={()=>{setReview(null);setStatus('Revisión descartada. No se ha copiado nada.');}} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">Descartar revisión</button>
      </div>
    </div>}
    {availability?.candidate && <p className="text-xs text-[var(--text-secondary)]">El respaldo protegido existe. Usa las opciones de recuperación de esta etapa; no se sobrescribirá al revisar otra copia.</p>}
    {status && <p role="status" aria-label="Estado de migración de respaldo" className="text-xs text-[var(--text-secondary)]">{status}</p>}
  </section>;
}
