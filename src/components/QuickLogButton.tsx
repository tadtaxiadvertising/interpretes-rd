'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Clock, Send, Loader2 } from 'lucide-react';
import { Modal } from './Modal';
import { quickLog } from '@/app/actions/quick-log';

const PENDING_REQUEST_STORAGE_KEY = 'interpretes-rd:quick-log:pending:v1';

type PendingRequest = { requestKey: string; durationSeconds: number };

function getPendingRequest(durationSeconds: number, fallback: React.MutableRefObject<PendingRequest | null>): PendingRequest {
  try {
    const raw = window.sessionStorage.getItem(PENDING_REQUEST_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PendingRequest>;
      if (typeof parsed.requestKey === 'string' && typeof parsed.durationSeconds === 'number' &&
          parsed.durationSeconds === durationSeconds) {
        const pending = { requestKey: parsed.requestKey, durationSeconds };
        fallback.current = pending;
        return pending;
      }
    }
    const pending = { requestKey: window.crypto.randomUUID(), durationSeconds };
    window.sessionStorage.setItem(PENDING_REQUEST_STORAGE_KEY, JSON.stringify(pending));
    fallback.current = pending;
    return pending;
  } catch {
    if (fallback.current?.durationSeconds === durationSeconds) return fallback.current;
    const pending = { requestKey: window.crypto.randomUUID(), durationSeconds };
    fallback.current = pending;
    return pending;
  }
}

function clearPendingRequest(requestKey: string, fallback: React.MutableRefObject<PendingRequest | null>) {
  if (fallback.current?.requestKey === requestKey) fallback.current = null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_REQUEST_STORAGE_KEY);
    if (raw && (JSON.parse(raw) as Partial<PendingRequest>).requestKey === requestKey) {
      window.sessionStorage.removeItem(PENDING_REQUEST_STORAGE_KEY);
    }
  } catch {
    // The in-memory fallback has already been cleared.
  }
}

export function QuickLogButton() {
  const [isOpen, setIsOpen] = useState(false);
  const [minutes, setMinutes] = useState('');
  const [seconds, setSeconds] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [needsReview, setNeedsReview] = useState(false);
  const submitInFlight = useRef(false);
  const pendingRequest = useRef<PendingRequest | null>(null);

  const router = useRouter();

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(PENDING_REQUEST_STORAGE_KEY);
      if (!raw) return;
      const pending = JSON.parse(raw) as Partial<PendingRequest>;
      if (typeof pending.requestKey !== 'string' || typeof pending.durationSeconds !== 'number' ||
          !Number.isInteger(pending.durationSeconds) || pending.durationSeconds <= 0) return;
      pendingRequest.current = { requestKey: pending.requestKey, durationSeconds: pending.durationSeconds };
      setMinutes(String(Math.floor(pending.durationSeconds / 60)));
      setSeconds(String(pending.durationSeconds % 60));
      setNeedsReview(true);
      setSubmissionError('Hay un intento anterior sin confirmación. Reintenta el mismo registro para recuperar su recibo sin duplicarlo.');
    } catch {
      // Storage may be unavailable; the current page still uses the in-memory key.
    }
  }, []);

  const enteredMinutes = Number(minutes || '0');
  const enteredSeconds = Number(seconds || '0');
  const validDuration = Boolean(minutes || seconds) &&
    Number.isInteger(enteredMinutes) && enteredMinutes >= 0 && enteredMinutes <= 100_000 &&
    Number.isInteger(enteredSeconds) && enteredSeconds >= 0 && enteredSeconds <= 59 &&
    (enteredMinutes > 0 || enteredSeconds > 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitInFlight.current || needsReview || !validDuration) return;
    submitInFlight.current = true;
    setIsSubmitting(true);
    setSubmissionError(null);
    const durationSeconds = enteredMinutes * 60 + enteredSeconds;
    const request = getPendingRequest(durationSeconds, pendingRequest);

    try {
      const formData = new FormData();
      formData.append('requestKey', request.requestKey);
      formData.append('durationMinutes', minutes || '0');
      formData.append('seconds', seconds || '0');

      const result = await quickLog(formData);
      if (!result.success) {
        if (result.code === 'CONFLICT') {
          setSubmissionError('No se pudo confirmar la operación o el período está bloqueado. Revisa tu historial antes de iniciar otro registro.');
          setNeedsReview(true);
        } else if (result.code === 'VALIDATION_ERROR') {
          setSubmissionError('Revisa la duración ingresada. No se guardó la llamada.');
        } else {
          setNeedsReview(true);
          setSubmissionError('No se pudo confirmar el guardado. Revisa tu historial antes de intentar registrar de nuevo esta llamada.');
        }
        return;
      }

      clearPendingRequest(request.requestKey, pendingRequest);
      setIsOpen(false);
      setMinutes('');
      setSeconds('');
      setNeedsReview(false);
      try {
        router.refresh();
      } catch {
        // The database receipt is durable; the next page load will show it.
      }
    } catch {
      // Keep the same durable key for the next attempt, including after reload.
      setNeedsReview(true);
      setSubmissionError('No se pudo confirmar el guardado. Revisa tu historial antes de intentar registrar de nuevo esta llamada.');
    } finally {
      submitInFlight.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <button
        onClick={() => setIsOpen(true)}
        id="btn-quick-log"
        className="theme-action-primary flex items-center gap-2 font-bold transition-colors px-5 sm:px-8 py-4 rounded-2xl"
      >
        <Plus size={20} aria-hidden="true" />
        <span>Registro Rápido</span>
      </button>

      <Modal
        isOpen={isOpen}
        onClose={() => { if (!submitInFlight.current) setIsOpen(false); }}
        closeDisabled={isSubmitting}
        closeLabel="Cerrar registro rápido"
        title="Registrar Llamada Manual"
        maxWidth="max-w-md"
      >
        <p className="text-sm text-[var(--text-secondary)] mb-6">Ingresa la duración exacta de la llamada.</p>
        <form onSubmit={handleSubmit} aria-label="Formulario de registro rápido" className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="minutes" className="block text-xs font-bold text-[var(--text-tertiary)] uppercase tracking-wider mb-2">Minutos</label>
              <div className="relative">
                <Clock className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" size={18} />
                <input
                  id="minutes" type="number" min="0" max="100000" step="1" disabled={isSubmitting || needsReview}
                  value={minutes}
                  onChange={(e) => { setMinutes(e.target.value); if (!needsReview) setSubmissionError(null); }}
                  placeholder="0"
                  className="w-full min-w-0 bg-[var(--theme-control-bg)] border border-[var(--theme-control-border)] rounded-2xl py-3 pl-12 pr-4 text-[var(--theme-control-text)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--theme-focus)] focus:ring-1 focus:ring-[var(--theme-focus)] transition-all font-mono"
                />
              </div>
            </div>
            <div>
              <label htmlFor="seconds" className="block text-xs font-bold text-[var(--text-tertiary)] uppercase tracking-wider mb-2">Segundos</label>
              <div className="relative">
                <Clock className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" size={18} />
                <input
                  id="seconds" type="number" min="0" max="59" disabled={isSubmitting || needsReview}
                  value={seconds}
                  onChange={(e) => { setSeconds(e.target.value); if (!needsReview) setSubmissionError(null); }}
                  placeholder="00"
                  className="w-full min-w-0 bg-[var(--theme-control-bg)] border border-[var(--theme-control-border)] rounded-2xl py-3 pl-12 pr-4 text-[var(--theme-control-text)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--theme-focus)] focus:ring-1 focus:ring-[var(--theme-focus)] transition-all font-mono"
                />
              </div>
            </div>
          </div>

          {submissionError && (
            <p role="alert" className="rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3 text-sm text-[var(--theme-warning)]">{submissionError}</p>
          )}
          {needsReview && (
            <div className="space-y-3 rounded-xl border border-amber-500/30 p-3">
              <a href="/dashboard" target="_blank" rel="noopener noreferrer" className="block text-sm font-semibold text-[var(--theme-link)] underline underline-offset-2">
                Abrir historial de llamadas en otra pestaña
              </a>
              <p className="text-xs text-[var(--text-secondary)]">
                Se conservaron la duración y la clave originales. Reintentar recupera el recibo de la misma operación; no crea una segunda llamada.
              </p>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => { setNeedsReview(false); setSubmissionError(null); }}
                className="theme-action-secondary w-full rounded-xl px-3 py-2 text-sm font-semibold"
              >
                Reintentar el mismo registro de forma segura
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting || needsReview || !validDuration}
            className="theme-action-primary w-full flex items-center justify-center gap-2 py-4 rounded-2xl font-bold text-lg transition-colors"
          >
            {isSubmitting ? <Loader2 className="w-6 h-6 animate-spin" /> : <><Send size={20} />Guardar Registro</>}
          </button>
        </form>
      </Modal>
    </>
  );
}
