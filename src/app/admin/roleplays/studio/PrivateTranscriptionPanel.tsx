'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type Batch = {
  id: string;
  total: number;
  completed: number;
  pending: number;
  waitingQuota: number;
  processing: number;
  reviewRequired: number;
  canReconstruct: boolean;
};
type Props = {
  audio: File;
  duration: number;
  disabled: boolean;
  getRevision: () => number;
  onImport: (file: File, source: File, revision: number) => Promise<void>;
};

type Suggestion = { excerpt: string; suggestion: string; reason: string };

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_SRT_BYTES = 1_000_000;
const POLL_MS = 5_000;
const MAX_VISIBLE_SUGGESTIONS = 10;

export default function PrivateTranscriptionPanel({ audio, duration, disabled, getRevision, onImport }: Props) {
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [status, setStatus] = useState('');
  const [reviewBatchId, setReviewBatchId] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [reviewStatus, setReviewStatus] = useState('');
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const upload = useRef<AbortController | null>(null);
  const poll = useRef<AbortController | null>(null);
  const result = useRef<AbortController | null>(null);
  const review = useRef<AbortController | null>(null);
  const resultStarted = useRef(false);
  const pollingStopped = useRef(false);
  const pollTimer = useRef<number | null>(null);
  const getRevisionRef = useRef(getRevision);
  const onImportRef = useRef(onImport);

  function stopPolling() {
    poll.current?.abort();
    poll.current = null;
    if (pollTimer.current !== null) {
      window.clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
  }
  useEffect(() => {
    getRevisionRef.current = getRevision;
    onImportRef.current = onImport;
  }, [getRevision, onImport]);
  useEffect(() => {
    resultStarted.current = false;
    pollingStopped.current = false;
    setSourceId(null);
    setBatches([]);
    setStatus('');
    setReviewBatchId(null);
    setReviewing(false);
    setReviewStatus('');
    setSuggestions([]);
    return () => {
      upload.current?.abort();
      result.current?.abort();
      review.current?.abort();
      stopPolling();
    };
  }, [audio]);

  const eligible = /\.mp3$/i.test(audio.name) && ['', 'audio/mpeg', 'audio/mp3'].includes(audio.type) &&
    audio.size > 0 && audio.size <= MAX_BYTES && duration > 0 && duration <= 7200;

  async function start() {
    if (!consent || !eligible || disabled || upload.current) return;
    const controller = new AbortController();
    upload.current = controller;
    const revision = getRevisionRef.current();
    setBusy(true);
    setConsent(false);
    setStatus('Reservando almacenamiento privado para el audio sintético…');
    try {
      const form = new FormData();
      const uploadAudio = audio.type ? audio : new File([audio], 'private-source.mp3', { type: 'audio/mpeg' });
      form.append('audio', uploadAudio, 'private-source.mp3');
      const response = await fetch('/api/admin/roleplays/studio/transcription/sources', {
        method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { 'x-transcription-consent': 'synthetic-only' }, body: form,
      });
      const body = await response.json().catch(() => null);
      if (controller.signal.aborted || upload.current !== controller) return;
      if (!response.ok || body?.success !== true || typeof body.id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.id)) {
        setStatus(response.status === 503 ? 'Carga privada desactivada por el administrador.' :
          response.status === 429 ? 'Demasiadas cargas. No se reenviará automáticamente.' :
          'No se pudo registrar la fuente sintética. No se reenviará automáticamente.');
        return;
      }
      if (revision !== getRevisionRef.current()) { setStatus('La edición cambió. Se descartó la fuente.'); return; }
      resultStarted.current = false;
      setSourceId(body.id);
      setStatus('Fuente registrada. Consultando el progreso del procesamiento…');
    } catch {
      if (!controller.signal.aborted) setStatus('No se confirmó la carga. No se reenviará automáticamente.');
    } finally {
      if (upload.current === controller) { upload.current = null; setBusy(false); }
    }
  }

  const fetchResult = useCallback(async (id: string, batchId: string) => {
    const controller = new AbortController();
    result.current = controller;
    const revision = getRevisionRef.current();
    try {
      const response = await fetch(
        `/api/admin/roleplays/studio/transcription/result?sourceId=${encodeURIComponent(id)}&batchId=${encodeURIComponent(batchId)}`,
        { credentials: 'same-origin', signal: controller.signal, cache: 'no-store' },
      );
      const body = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok || body?.success !== true || typeof body.srt !== 'string' || !body.srt.trim() ||
          new Blob([body.srt]).size > MAX_SRT_BYTES) {
        setStatus(response.status === 409 ? 'La transcripción aún no está lista para revisión.' :
          'No se pudo preparar el SRT. No se reenviará automáticamente.');
        return;
      }
      if (revision !== getRevisionRef.current()) { setStatus('La edición cambió. Se descartó el SRT.'); return; }
      setReviewBatchId(batchId);
      setStatus('SRT listo. Revisa los tiempos y hablantes antes de publicar.');
      await onImportRef.current(new File([body.srt], 'transcripcion-privada.srt', { type: 'application/x-subrip' }), audio, revision);
    } catch {
      if (!controller.signal.aborted) setStatus('No se confirmó el resultado. No se reenviará automáticamente.');
    } finally {
      if (result.current === controller) result.current = null;
    }
  }, [audio]);

  const reviewText = useCallback(async () => {
    if (!sourceId || !reviewBatchId || reviewing) return;
    const controller = new AbortController();
    review.current = controller;
    setReviewing(true);
    setReviewStatus('Consultando sugerencias del proveedor…');
    setSuggestions([]);
    try {
      const response = await fetch('/api/admin/roleplays/studio/transcription/review', {
        method: 'POST', credentials: 'same-origin', signal: controller.signal, cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceId, batchId: reviewBatchId }),
      });
      const body = await response.json().catch(() => null);
      if (controller.signal.aborted || review.current !== controller) return;
      if (!response.ok || body?.success !== true || !Array.isArray(body.suggestions)) {
        setReviewStatus(response.status === 503 ? 'Revisión de texto desactivada por el administrador.' :
          response.status === 413 ? 'El texto supera el límite de revisión.' :
          response.status === 429 ? 'Cuota de revisión agotada. No se reenviará automáticamente.' :
          'No se pudo revisar el texto. No se reenviará automáticamente.');
        return;
      }
      const rows = (body.suggestions as unknown[]).filter((item): item is Suggestion => {
        if (!item || typeof item !== 'object') return false;
        const value = item as Record<string, unknown>;
        return typeof value.excerpt === 'string' && typeof value.suggestion === 'string' &&
          typeof value.reason === 'string';
      }).slice(0, 50);
      setSuggestions(rows);
      setReviewStatus(rows.length === 0 ? 'Sin sugerencias: el texto no requiere cambios.' :
        'Sugerencias listas. Son orientativas y no se aplican automáticamente.');
    } catch {
      if (!controller.signal.aborted) {
        setReviewStatus('No se confirmó la revisión. No se reenviará automáticamente.');
      }
    } finally {
      if (review.current === controller) {
        review.current = null;
        setReviewing(false);
      }
    }
  }, [sourceId, reviewBatchId, reviewing]);

  useEffect(() => {
    if (!sourceId || disabled) return;
    let active = true;
    pollingStopped.current = false;
    async function check() {
      if (!sourceId || active === false || pollingStopped.current || poll.current || resultStarted.current) return;
      const controller = new AbortController();
      poll.current = controller;
      try {
        const response = await fetch(`/api/admin/roleplays/studio/transcription/status?sourceId=${encodeURIComponent(sourceId)}`, {
          credentials: 'same-origin', signal: controller.signal, cache: 'no-store',
        });
        const body = await response.json().catch(() => null);
        if (!active || pollingStopped.current || controller.signal.aborted || poll.current !== controller) return;
        if (!response.ok || body?.success !== true || !Array.isArray(body.batches)) {
          pollingStopped.current = true;
          stopPolling();
          setStatus(response.status === 503 ? 'Procesamiento desactivado por el administrador.' :
            response.status === 429 ? 'Demasiadas consultas de estado. La revisión se detuvo.' :
            'No se pudo leer el progreso. La revisión se detuvo.');
          return;
        }
        const rows = body.batches as Batch[];
        setBatches(rows);
        const ready = rows.find(row => row.canReconstruct);
        if (rows.some(row => row.reviewRequired > 0)) {
          pollingStopped.current = true;
          stopPolling();
          setStatus('Hay fragmentos que requieren revisión editorial; no se reenviarán automáticamente.');
        } else if (ready) {
          resultStarted.current = true;
          stopPolling();
          setStatus('Transcripción completa. Preparando el SRT para revisión…');
          await fetchResult(sourceId, ready.id);
        } else if (rows.some(row => row.waitingQuota > 0)) {
          setStatus('Sin cuota disponible. La revisión esperará sin reenviar automáticamente.');
        } else if (rows.length === 0) {
          setStatus('Fuente registrada en cola privada. Esperando ejecución del worker…');
        } else {
          setStatus('Procesando audio…');
        }
      } catch {
        if (active && !controller.signal.aborted && !pollingStopped.current) {
          pollingStopped.current = true;
          stopPolling();
          setStatus('No se pudo consultar el progreso. La revisión se detuvo.');
        }
      } finally {
        if (poll.current === controller) poll.current = null;
      }
    }
    void check();
    pollTimer.current = window.setInterval(() => { void check(); }, POLL_MS);
    return () => { active = false; stopPolling(); };
  }, [sourceId, disabled, fetchResult]);

  function cancel() {
    upload.current?.abort();
    upload.current = null;
    result.current?.abort();
    result.current = null;
    review.current?.abort();
    review.current = null;
    stopPolling();
    pollingStopped.current = true;
    resultStarted.current = true;
    setBusy(false);
    setReviewing(false);
    setStatus('Espera cancelada. El procesamiento pudo continuar; no se reenviará automáticamente.');
  }

  const progress = batches[0];
  return <details className="mt-4 rounded-lg border border-[var(--border)] p-3">
    <summary className="cursor-pointer text-sm font-semibold text-[var(--foreground)]">Transcripción privada · flujo completo</summary>
    <p className="mt-2 text-xs text-[var(--text-secondary)]">Sólo MP3 sintéticos sin datos personales. El audio se guarda en almacenamiento privado y se procesa por etapas; cancelar la espera no revoca trabajos ya iniciados. El administrador puede mantener esta función desactivada.</p>
    {!eligible && <p className="mt-2 text-xs">Requiere MP3 de hasta 32 MiB y 2 horas.</p>}
    <label className="mt-3 flex items-start gap-2 text-sm">
      <input type="checkbox" checked={consent} disabled={!eligible || busy || disabled} onChange={event => setConsent(event.currentTarget.checked)}/>
      Confirmo que este MP3 es sintético y no contiene datos personales.
    </label>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" disabled={!consent || !eligible || busy || disabled} onClick={() => void start()}
        className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Registrar fuente privada</button>
      {(busy || sourceId) && <button type="button" onClick={cancel}
        className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm">Cancelar espera</button>}
    </div>
    {progress && <p role="status" className="mt-2 text-xs text-[var(--text-secondary)]">
      Fragmentos: {progress.completed}/{progress.total} completados · {progress.processing} en proceso · {progress.pending} pendientes · {progress.waitingQuota} en espera de cuota · {progress.reviewRequired} para revisión.
    </p>}
    {status && <p role="status" className="mt-2 text-xs text-[var(--text-secondary)]">{status}</p>}
    {reviewBatchId && <div className="mt-3 rounded-lg border border-[var(--border)] p-3">
      <button type="button" disabled={disabled || reviewing} onClick={() => void reviewText()}
        className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">
        {reviewing ? 'Revisando texto…' : 'Revisar texto (sugerencias)'}
      </button>
      {reviewStatus && <p role="status" className="mt-2 text-xs text-[var(--text-secondary)]">{reviewStatus}</p>}
      {suggestions.length > 0 && <div className="mt-2">
        <p className="text-xs font-semibold">Sugerencias ({suggestions.length}); revisión manual.</p>
        <ul className="mt-1 space-y-1 text-xs">
          {suggestions.slice(0, MAX_VISIBLE_SUGGESTIONS).map((item, index) => (
            <li key={`${item.excerpt}-${index}`} className="rounded border border-[var(--border)] p-2">
              <span className="font-semibold">«{item.excerpt.slice(0, 120)}»</span>
              {' → '}
              <span>«{item.suggestion.slice(0, 120)}»</span>
              <span className="block text-[var(--text-secondary)]">{item.reason.slice(0, 160)}</span>
            </li>
          ))}
        </ul>
        {suggestions.length > MAX_VISIBLE_SUGGESTIONS && <p className="mt-1 text-xs text-[var(--text-secondary)]">
          Mostrando {MAX_VISIBLE_SUGGESTIONS} de {suggestions.length}.
        </p>}
      </div>}
    </div>}
  </details>;
}
