'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import {
  listCandidateDocumentsAction,
  reviewRecruitmentDocumentAction,
  type RecruitmentDocumentView,
} from '@/app/actions/recruitment-documents';

const STATUS_LABELS: Record<string, string> = {
  UPLOADED: 'Recibido',
  UNDER_REVIEW: 'En revisión',
  APPROVED: 'Aprobado',
  REJECTED: 'Rechazado',
};

const TYPE_LABELS: Record<string, string> = {
  CV: 'Currículum',
  IDENTITY: 'Identificación (verificar frente y reverso de la cédula cuando corresponda)',
};

export function CandidateDocumentReview({ candidateId }: { candidateId: number }) {
  // Remount the document state on selection changes; never show the previous dossier.
  return <CandidateDocumentReviewContent key={candidateId} candidateId={candidateId} />;
}

function CandidateDocumentReviewContent({ candidateId }: { candidateId: number }) {
  const router = useRouter();
  const [documents, setDocuments] = useState<RecruitmentDocumentView[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const load = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const result = await listCandidateDocumentsAction(candidateId);
      if (!result.success || !result.data) {
        setDocuments([]);
        setError(result.error ?? 'No se pudieron cargar los documentos.');
        return;
      }
      setDocuments(result.data.documents);
    } catch {
      setDocuments([]);
      setError('No se pudieron cargar los documentos. Inténtalo de nuevo.');
    } finally {
      setIsLoading(false);
    }
  }, [candidateId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function review(documentId: string, decision: 'APPROVED' | 'REJECTED') {
    setBusyId(documentId);
    setError(null);
    try {
      const result = await reviewRecruitmentDocumentAction({
        documentId,
        decision,
        rejectionReason: reasons[documentId],
      });
      if (!result.success) {
        setError(result.error ?? 'No se pudo actualizar la revisión.');
        return;
      }
      await load();
      router.refresh();
    } catch {
      setError('No se pudo actualizar la revisión. Inténtalo de nuevo.');
    } finally {
      setBusyId(null);
    }
  }

  if (isLoading) return <p role="status" className="py-6 text-center text-sm text-[var(--text-secondary)]">Consultando documentos…</p>;

  if (documents.length === 0 && !error) {
    return <p className="py-6 text-center text-sm text-[var(--text-secondary)]">Todavía no hay documentos cargados.</p>;
  }

  return (
    <div className="space-y-3">
      {error && <div><p role="alert" className="flex items-center gap-2 rounded-xl border border-red-500/20 bg-red-500/10 p-3 text-sm text-[var(--theme-danger)]"><AlertCircle size={15} />{error}</p><button type="button" onClick={() => void load()} className="mt-2 text-sm underline">Actualizar documentos</button></div>}
      {documents.map((document) => {
        const isBusy = busyId === document.id;
        const superseded = document.status === 'REJECTED' && document.rejectionReason === 'Reemplazado por una carga más reciente';
        return (
          <div key={document.id} className="rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold">{TYPE_LABELS[document.type] ?? document.type}</p>
              <span className={document.status === 'APPROVED' ? 'text-[var(--theme-success)]' : document.status === 'REJECTED' ? 'text-[var(--theme-danger)]' : 'text-[var(--theme-warning)]'}>
                {STATUS_LABELS[document.status] ?? document.status}
              </span>
            </div>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              {new Date(document.createdAt).toLocaleString('es-DO', { timeZone: 'America/Santo_Domingo' })} · {(document.size / 1024).toFixed(0)} KB
            </p>
            {document.securityReview === 'blocked' && <p className="mt-2 text-sm text-[var(--theme-warning)]">Evidencia de seguridad no disponible o inválida. Solicita una nueva carga.</p>}
            {document.securityReview === 'evidence-recorded' && <p className="mt-2 text-xs text-[var(--text-secondary)]">Evidencia de análisis registrada. No certifica la integridad posterior del archivo.</p>}
            {document.downloadUrl && (
              <a href={document.downloadUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm font-semibold text-blue-400 underline underline-offset-2">
                Abrir documento
              </a>
            )}
            {document.rejectionReason && (
              <p className="mt-2 text-xs text-[var(--theme-danger)]">Motivo: {document.rejectionReason}</p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input
                aria-label={`Motivo de rechazo de ${TYPE_LABELS[document.type] ?? document.type}`}
                value={reasons[document.id] ?? ''}
                onChange={(event) => setReasons((prev) => ({ ...prev, [document.id]: event.target.value }))}
                placeholder="Motivo si se rechaza"
                className="min-w-0 flex-1 rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 py-2 text-sm text-[var(--foreground)]"
              />
              <button
                type="button"
                disabled={isBusy || document.securityReview === 'blocked' || document.status === 'REJECTED' || document.status === 'APPROVED'}
                onClick={() => review(document.id, 'APPROVED')}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                {isBusy ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                Aprobar
              </button>
              <button
                type="button"
                disabled={isBusy || superseded || !reasons[document.id]?.trim()}
                onClick={() => review(document.id, 'REJECTED')}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-red-500/40 px-3 py-2 text-sm font-semibold text-[var(--theme-danger)] disabled:opacity-50"
              >
                <XCircle size={14} />
                Rechazar
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
