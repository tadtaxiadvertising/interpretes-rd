'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, FileCheck2, Loader2, UploadCloud } from 'lucide-react';
import {
  listMyRecruitmentDocumentsAction,
  uploadRecruitmentDocumentAction,
  type RecruitmentDocumentView,
} from '@/app/actions/recruitment-documents';
import type { UploadableDocumentType } from '@/lib/recruitment/documents';

const STATUS_LABELS: Record<string, string> = {
  UPLOADED: 'Recibido · pendiente de revisión',
  UNDER_REVIEW: 'En revisión',
  APPROVED: 'Aprobado',
  REJECTED: 'Rechazado',
};

type Props = {
  type: UploadableDocumentType;
  title: string;
  description: string;
  onApprovedChange?: (approved: boolean) => void;
  pdfOnly?: boolean;
};

export function DocumentUploadPanel({ type, title, description, onApprovedChange, pdfOnly = false }: Props) {
  const [documents, setDocuments] = useState<RecruitmentDocumentView[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError(false);
    try {
      const result = await listMyRecruitmentDocumentsAction(type);
      if (!result.success || !result.data) throw new Error('DOCUMENT_LIST_UNAVAILABLE');
      setDocuments(result.data.documents.filter((document) => document.type === type));
      onApprovedChange?.(result.data.identityApproved);
    } catch {
      setDocuments([]);
      setLoadError(true);
    } finally {
      setIsLoading(false);
    }
  }, [type, onApprovedChange]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleUpload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isUploading || isLoading || loadError) return;
    setError(null);
    setNotice(null);
    const form = event.currentTarget;
    const input = form.elements.namedItem('file') as HTMLInputElement | null;
    if (!input?.files?.[0]) {
      setError('Selecciona un archivo antes de continuar.');
      return;
    }
    if (pdfOnly && input.files[0].type !== 'application/pdf') {
      setError('Adjunta ambas caras de tu cédula en un solo archivo PDF.');
      return;
    }
    setIsUploading(true);
    try {
      const data = new FormData();
      data.set('type', type);
      data.set('file', input.files[0]);
      const result = await uploadRecruitmentDocumentAction(data);
      if (!result.success) {
        setError(result.error ?? 'No se pudo subir el documento.');
        return;
      }
      input.value = '';
      setNotice(type === 'IDENTITY'
        ? 'Identificación recibida. El administrador debe aprobarla antes de activar tu cuenta.'
        : 'Currículum recibido correctamente.');
      await load();
    } catch {
      setError('No se pudo subir el documento. Revisa tu conexión e inténtalo de nuevo.');
    } finally {
      setIsUploading(false);
    }
  }

  const current = documents[0];

  return (
    <section className="rounded-2xl border border-white/10 bg-white/[0.04] p-5">
      <div className="flex items-start gap-3">
        <div className="rounded-xl bg-blue-500/10 p-2 text-blue-300"><FileCheck2 size={20} /></div>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold">{title}</h3>
          <p className="mt-1 text-sm leading-6 text-[var(--text-secondary)]">{description}</p>
        </div>
      </div>

      {isLoading && <p role="status" className="mt-3 text-sm text-[var(--text-secondary)]">Consultando documento…</p>}
      {loadError && <div className="mt-3 text-sm"><p role="alert">No se pudo consultar el documento. Su estado no está confirmado.</p><button type="button" onClick={() => void load()} className="mt-2 underline">Reintentar consulta</button></div>}

      {!isLoading && !loadError && current && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/10 px-4 py-3 text-sm">
          <span className="min-w-0 break-all">{current.mimeType} · {(current.size / 1024).toFixed(0)} KB</span>
          <span className={current.status === 'APPROVED' ? 'text-emerald-300' : current.status === 'REJECTED' ? 'text-red-300' : 'text-blue-300'}>
            {STATUS_LABELS[current.status] ?? current.status}
          </span>
          {current.downloadUrl && (
            <a href={current.downloadUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-blue-300 underline underline-offset-2">
              Ver archivo
            </a>
          )}
          {current.rejectionReason && current.status === 'REJECTED' && (
            <p className="w-full text-xs text-red-300">{current.rejectionReason}</p>
          )}
        </div>
      )}

      <form onSubmit={handleUpload} className="mt-4 space-y-3">
        <input
          type="file"
          name="file"
          disabled={isUploading || isLoading || loadError}
          aria-label={title}
          accept={pdfOnly ? '.pdf,application/pdf' : type === 'IDENTITY' ? '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png' : '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document'}
          className="block w-full text-sm text-[var(--text-secondary)] file:mr-3 file:rounded-lg file:border-0 file:bg-blue-600 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white hover:file:bg-blue-500"
        />
        <button
          type="submit"
          disabled={isUploading || isLoading || loadError}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isUploading ? <Loader2 size={16} className="animate-spin" /> : <UploadCloud size={16} />}
          {isUploading ? 'Subiendo…' : current ? 'Reemplazar archivo' : 'Subir archivo'}
        </button>
      </form>

      {error && <p role="alert" className="mt-3 flex items-center gap-2 text-sm text-red-300"><AlertCircle size={15} />{error}</p>}
      {notice && <p role="status" className="mt-3 flex items-center gap-2 text-sm text-emerald-300"><CheckCircle2 size={15} />{notice}</p>}
    </section>
  );
}
