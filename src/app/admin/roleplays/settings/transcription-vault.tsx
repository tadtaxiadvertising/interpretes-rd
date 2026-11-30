'use client';
import { useRef, useState, type FormEvent } from 'react';
import type { VaultStatus } from '@/lib/transcription/credential-vault';
import { saveStagedGroqCredential, testStagedGroqCredential, selectStagedGroqCredential } from '@/app/actions/transcription-credentials';

export default function TranscriptionVault({initial,canStage,canSelect,selected}:{initial:VaultStatus;canStage:boolean;canSelect:boolean;selected:boolean}) {
  const [status,setStatus]=useState(initial);
  const [pending,setPending]=useState(false);
  const [notice,setNotice]=useState('');
  const [uncertain,setUncertain]=useState(false);
  const [testing,setTesting]=useState(false);
  const [selection,setSelection]=useState(selected);
  const [models,setModels]=useState<string[]>([]);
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
  async function testConnection(){
    if(!canStage||status!=='staged'||inFlight.current||uncertain)return;
    inFlight.current=true;setTesting(true);setModels([]);setNotice('');
    try {
      const result=await testStagedGroqCredential();
      if(result.status==='accepted'){
        setModels(result.models);
        setNotice('Credencial aceptada para consultar modelos. Esto no confirma cuota, plan ni transcripción real.');
      } else {
        const messages={invalid_credential:'Groq rechazó la clave.',forbidden:'Acceso denegado por Groq.',rate_limited:'Límite de consultas. Inténtalo más tarde.',unavailable:'No se pudo confirmar la conexión.',invalid_response:'Respuesta del proveedor no válida.',blocked:'Prueba desactivada o requisitos pendientes.',unauthorized:'No autorizado.'};
        setNotice(messages[result.status]);
      }
    }catch{setNotice('No se pudo confirmar la conexión. No se reenviará automáticamente.');}
    finally{inFlight.current=false;setTesting(false);}
  }
  async function selectCredential(){
    if(!canSelect||status!=='staged'||inFlight.current||uncertain)return;
    inFlight.current=true;setTesting(true);setNotice('');
    try {
      const outcome=await selectStagedGroqCredential();
      if(outcome==='selected'){setSelection(true);setNotice('Credencial seleccionada tras verificar el modelo. No se ha activado la transcripción.');}
      else if(outcome==='rate_limited'){setNotice('Espera al menos un minuto entre consultas de Groq.');}
      else {setUncertain(true);setNotice('No se confirmó la selección. Recarga los ajustes antes de repetir.');}
    }catch{setUncertain(true);setNotice('Resultado no confirmado. Recarga los ajustes.');}
    finally{inFlight.current=false;setTesting(false);}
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
    {status==='staged'&&canStage&&!uncertain&&<button type="button" disabled={testing||pending} onClick={()=>void testConnection()} className="theme-action-secondary rounded-lg min-h-11 px-3 text-sm font-semibold">{testing?'Comprobando…':'Probar conexión con Groq'}</button>}
    {status==='staged'&&<p className="text-sm">{selection?'Credencial seleccionada para el origen bóveda.':'Credencial aún no seleccionada.'}</p>}
    {status==='staged'&&canSelect&&!uncertain&&!selection&&<button type="button" disabled={testing||pending} onClick={()=>void selectCredential()} className="theme-action-secondary rounded-lg min-h-11 px-3 text-sm font-semibold">Verificar y seleccionar clave</button>}
    {models.length>0&&<ul aria-label="Modelos disponibles" className="space-y-1 text-xs">{models.map(model=><li key={model}>{model}</li>)}</ul>}
    {notice&&<p role="status" className="text-sm">{notice}</p>}
    {uncertain&&<button type="button" onClick={()=>window.location.reload()} className="theme-action-secondary rounded-lg px-3 py-2 text-sm">Recargar configuración</button>}
    <p className="text-xs text-[var(--text-secondary)]">La clave guardada permanece en preparación. La prueba solo consulta modelos; no activa la credencial ni envía grabaciones. La selección no activa el procesamiento. La rotación requiere una fase posterior.</p>
  </section>;
}
