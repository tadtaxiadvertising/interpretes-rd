'use client';
import { useRef, useState, type FormEvent } from 'react';
import type { VaultStatus } from '@/lib/transcription/credential-vault';
import { saveStagedGroqCredential } from '@/app/actions/transcription-credentials';

export default function TranscriptionVault({initial,canStage}:{initial:VaultStatus;canStage:boolean}) {
  const [status,setStatus]=useState(initial);
  const [pending,setPending]=useState(false);
  const [notice,setNotice]=useState('');
  const [uncertain,setUncertain]=useState(false);
  const inFlight=useRef(false);
  const editable=canStage&&status==='empty'&&!uncertain;
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!editable||inFlight.current)return;
    const form=event.currentTarget;
    const secret=new FormData(form).get('credential');
    form.reset();
    inFlight.current=true;
    setPending(true);
    setNotice('');
    try {
      const outcome=await saveStagedGroqCredential(secret);
      if(outcome==='saved'){setStatus('staged');setNotice('Clave guardada y cifrada. Groq no se ha activado.');}
      else if(outcome==='invalid'){setNotice('Formato de clave no válido.');}
      else {setUncertain(true);setNotice('No se confirmó un nuevo guardado. Recarga la configuración antes de intentar otra vez.');}
    } catch {setUncertain(true);setNotice('Resultado no confirmado. Recarga la configuración antes de intentar otra vez.');}
    finally {inFlight.current=false;setPending(false);}
  }
  const labels:Record<VaultStatus,string>={disabled:'Bóveda desactivada',key_missing:'Falta configurar la clave maestra',empty:'Sin clave guardada',staged:'Clave cifrada registrada',recovery_required:'Requiere recuperación de la clave maestra original',unavailable:'Bóveda no disponible'};
  return <section aria-labelledby="groq-vault-title" className="rounded-xl border border-[var(--border)] p-4 space-y-3">
    <h2 id="groq-vault-title" className="text-lg font-semibold">Credenciales Groq</h2>
    <p className="text-sm text-[var(--text-secondary)]">{labels[status]}. El registro no cambia la credencial activa ni consume API.</p>
    {editable&&<form onSubmit={submit} className="space-y-2">
      <label htmlFor="groq-vault-credential" className="block text-sm font-medium">Nueva clave API</label>
      <input id="groq-vault-credential" name="credential" type="password" autoComplete="new-password" required minLength={16} maxLength={512} disabled={pending} className="w-full rounded-lg border border-[var(--border)] bg-[var(--theme-surface-muted)] p-2"/>
      <button type="submit" disabled={pending} className="theme-action-primary rounded-lg min-h-11 px-3 text-sm font-semibold">{pending?'Guardando…':'Guardar clave cifrada'}</button>
    </form>}
    {status==='empty'&&!canStage&&<p className="text-xs">Desactiva primero todos los procesos de transcripción.</p>}
    {notice&&<p role="status" className="text-sm">{notice}</p>}
    {uncertain&&<button type="button" onClick={()=>window.location.reload()} className="theme-action-secondary rounded-lg px-3 py-2 text-sm">Recargar configuración</button>}
    <p className="text-xs text-[var(--text-secondary)]">La clave guardada permanece en preparación. La selección, prueba y rotación de credenciales requieren una fase posterior.</p>
  </section>;
}
