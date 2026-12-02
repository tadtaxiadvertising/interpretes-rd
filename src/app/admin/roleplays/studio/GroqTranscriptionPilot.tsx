'use client';

import { useEffect, useRef, useState } from 'react';

type PilotResult = { source: File; revision: number; srt: string };
type ConfigDetails = {
  provider: string;
  model: string | null;
  credentialSource: 'vault' | 'environment' | 'invalid';
  limits: {
    secondsPerHour: number | null;
    secondsPerDay: number | null;
    requestsPerMinute: number | null;
    requestsPerDay: number | null;
  };
};
type Props = {
  audio: File;
  duration: number;
  disabled: boolean;
  getRevision: () => number;
  onImport: (file: File, source: File, revision: number) => Promise<void>;
};

export default function GroqTranscriptionPilot({audio,duration,disabled,getRevision,onImport}: Props) {
  const [consent,setConsent] = useState(false);
  const [busy,setBusy] = useState(false);
  const [checking,setChecking] = useState(false);
  const [status,setStatus] = useState('');
  const [config,setConfig] = useState<ConfigDetails | null>(null);
  const [result,setResult] = useState<PilotResult | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => { request.current?.abort(); request.current = null; };
  },[audio]);
  const eligible = /\.mp3$/i.test(audio.name) && ['','audio/mpeg','audio/mp3'].includes(audio.type) &&
    audio.size > 0 && audio.size <= 15 * 1024 * 1024 && duration > 0 && duration <= 1800;
  const current = result?.source === audio && result.revision === getRevision() ? result : null;
  async function checkConfiguration() {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    setStatus('Comprobando configuración del servidor…');
    try {
      const response = await fetch('/api/admin/roleplays/studio/transcription?details=1',{
        method:'GET', credentials:'same-origin', cache:'no-store', signal:controller.signal,
      });
      const body = await response.json().catch(()=>null);
      if (controller.signal.aborted || request.current !== controller) return;
      if (response.ok && body?.success === true && body.configurationReady === true) {
        if (typeof body.provider === 'string' && body.limits && typeof body.limits === 'object') {
          setConfig({
            provider: body.provider,
            model: typeof body.model === 'string' ? body.model : null,
            credentialSource: body.credentialSource === 'vault' || body.credentialSource === 'environment' ? body.credentialSource : 'invalid',
            limits: body.limits,
          });
        }
        setStatus('Configuración del servidor válida. Falta una transcripción real para verificar Groq y las cuotas.');
      } else {
        setConfig(null);
        setStatus(
          body?.code === 'TRANSCRIPTION_DISABLED' ? 'La transcripción está desactivada en el servidor.' :
          body?.code === 'TRANSCRIPTION_BUSY' ? 'Hay otra transcripción en curso.' :
          response.status === 429 ? 'Límite de consultas. Inténtalo más tarde.' :
          response.status === 401 || response.status === 403 ? 'No se autorizó la consulta de configuración.' :
          'No se confirmó la configuración. Revisa Configuración Audio Studio.',
        );
      }
    } catch {
      if (!controller.signal.aborted) setStatus('No fue posible consultar la configuración del servidor.');
    } finally {
      if (request.current === controller) {request.current = null; setChecking(false);}
      else if (!request.current) setChecking(false);
    }
  }
  async function generate() {
    if (!consent || !eligible || disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const revision = getRevision();
    setBusy(true); setResult(null); setConsent(false); setStatus('Transcribiendo el audio de prueba con Groq…');
    try {
      const form = new FormData();
      form.append('audio',audio,'pilot.mp3');
      const response = await fetch('/api/admin/roleplays/studio/transcription',{
        method:'POST', credentials:'same-origin', signal:controller.signal,
        headers:{'x-transcription-consent':'synthetic-only'},body:form,
      });
      const body = await response.json().catch(() => null);
      if (controller.signal.aborted || request.current !== controller) return;
      if (!response.ok || body?.success !== true || typeof body.srt !== 'string' || !body.srt.trim() ||
          new Blob([body.srt]).size > 1_000_000 || !Number.isFinite(body.durationSeconds) ||
          Math.abs(body.durationSeconds-duration) > Math.max(1,duration*0.03)) {
        // Use only allowlisted codes, never display arbitrary upstream errors.
        const messages: Record<string,string> = {
          TRANSCRIPTION_DISABLED: 'La transcripción está desactivada en el servidor. Revisa Configuración Audio Studio.',
          TRANSCRIPTION_BUSY: 'Hay otra transcripción en curso. No se reenviará automáticamente.',
          TRANSCRIPTION_CONFIGURATION_UNAVAILABLE: 'No está disponible la configuración de Groq o el registro de cuota. Revisa Configuración Audio Studio.',
          TRANSCRIPTION_PROVIDER_AUTH: 'Groq rechazó las credenciales o los permisos. Verifica la conexión en Configuración Audio Studio.',
          TRANSCRIPTION_PROVIDER_UNAVAILABLE: 'Groq no está disponible temporalmente. No se reenviará automáticamente.',
          TRANSCRIPTION_PROVIDER_REJECTED: 'Groq rechazó el formato o la solicitud del audio.',
          TRANSCRIPTION_PROVIDER_INVALID_RESPONSE: 'Groq devolvió una respuesta incompleta o inesperada.',
          TRANSCRIPTION_NETWORK_ERROR: 'Error de conexión con Groq. No se reenviará automáticamente.',
          TRANSCRIPTION_EMPTY: 'No se detectó habla utilizable en el audio (transcripción vacía).',
          TRANSCRIPTION_INVALID_SEGMENTS: 'Groq devolvió segmentos de tiempo incompatibles; no se modificó el editor.',
          TRANSCRIPTION_AUDIO_INVALID: 'No se pudo decodificar el archivo MP3. Comprueba que el audio sea válido.',
        };
        const code = typeof body?.code === 'string' ? body.code : '';
        setStatus(!response.ok && Object.hasOwn(messages,code) ? messages[code] :
          response.status === 503 ? 'Servicio de transcripción no disponible. Comprueba su configuración.' :
          response.status === 429 ? 'Cuota o límite de solicitudes agotado. No se reenviará automáticamente.' :
          response.status === 401 || response.status === 403 ? 'No se autorizó la solicitud. Comprueba tu sesión y el consentimiento.' :
          'No fue posible validar la transcripción. No se modificó el editor.');
        return;
      }
      if (revision !== getRevision()) { setStatus('La edición cambió. Se descartó la respuesta.'); return; }
      setResult({source:audio,revision,srt:body.srt});
      setStatus('Transcripción preparada. Revisa los cortes y asigna los tres perfiles antes de aplicar al editor.');
    } catch {
      if (!controller.signal.aborted) setStatus('No se confirmó el resultado. No se reenviará automáticamente.');
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }
  function cancel() {
    request.current?.abort(); request.current = null; setBusy(false);
    setStatus('Espera cancelada. El proveedor podría haber recibido el audio; no se reenviará automáticamente.');
  }
  return <details className="mt-4 rounded-lg border border-[var(--border)] p-3" onToggle={event => {
    if (event.currentTarget.open && !config && !checking && !busy && !disabled) {
      void checkConfiguration();
    }
  }}>
    <summary className="cursor-pointer text-sm font-semibold text-[var(--foreground)]">Groq · Transcripción piloto</summary>
    <p className="mt-2 text-xs text-[var(--text-secondary)]">Solo audios sintéticos sin datos personales. El archivo se enviará a Groq; cancelar la espera no revoca el envío. El piloto puede estar desactivado por el administrador. Separa frases usando marcas temporales de palabras cuando están disponibles. No identifica las voces: asigna Cliente, Hispanohablante e Intérprete original en la revisión siguiente.</p>
    {config && <dl className="mt-2 grid grid-cols-2 gap-2 rounded-md border border-[var(--border)] bg-[var(--theme-surface-muted)] p-2 text-xs">
      <div><dt className="text-[var(--text-secondary)]">Proveedor / Modelo</dt><dd className="font-medium">{config.provider} · {config.model ?? 'No válido'}</dd></div>
      <div><dt className="text-[var(--text-secondary)]">Credencial</dt><dd className="font-medium">{config.credentialSource === 'vault' ? 'Bóveda cifrada' : config.credentialSource === 'environment' ? 'Entorno del servidor' : 'No válida'}</dd></div>
      <div className="col-span-2"><dt className="text-[var(--text-secondary)]">Límites internos</dt><dd className="font-medium">
        {config.limits.secondsPerHour ?? '—'} s/h · {config.limits.secondsPerDay ?? '—'} s/día · {config.limits.requestsPerMinute ?? '—'} req/min · {config.limits.requestsPerDay ?? '—'} req/día
      </dd></div>
    </dl>}
    {!eligible && <p className="mt-2 text-xs">Requiere MP3 de hasta 15 MiB y 30 minutos.</p>}
    <label className="mt-3 flex items-start gap-2 text-sm">
      <input type="checkbox" checked={consent} disabled={!eligible || busy || checking || disabled} onChange={e=>setConsent(e.currentTarget.checked)}/>
      Confirmo que este audio es sintético y no contiene datos personales.
    </label>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" disabled={checking || busy || disabled} onClick={()=>void checkConfiguration()} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">{checking?'Comprobando…':'Comprobar configuración'}</button>
      <button type="button" disabled={!consent || !eligible || busy || checking || disabled} onClick={()=>void generate()} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Generar SRT con Groq</button>
      {busy && <button type="button" onClick={cancel} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm">Cancelar espera</button>}
      {current && <button type="button" disabled={disabled || busy || checking} onClick={()=>{setResult(null);void onImport(new File([current.srt],'groq-pilot.srt',{type:'application/x-subrip'}),current.source,current.revision);}} className="theme-action-primary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Revisar e importar SRT</button>}
    </div>
    {status && <p role="status" className="mt-2 text-xs text-[var(--text-secondary)]">{status}</p>}
  </details>;
}
