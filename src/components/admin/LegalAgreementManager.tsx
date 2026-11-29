'use client';

import { useState } from 'react';
import { approveLegalAgreementDraft, getLegalAgreementAdminData, publishLegalAgreementDraft, saveLegalAgreementDraft } from '@/app/actions/legal-agreements';

type Agreement = { id: string; version: string; title: string; content: string; contentHash?: string; publishedAt?: Date | null; updatedAt?: Date; legalReviewedAt?: Date | null; legalReviewedBy?: string | null };
type Data = { published: Agreement | null; drafts: Agreement[]; acceptances: number };

const AGREEMENT_DATE_FORMAT = new Intl.DateTimeFormat('es-DO', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Santo_Domingo',
});

/** Deterministic server/client formatting: no implicit locale or host timezone. */
export function formatAgreementDate(value: Date | string | null | undefined): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? AGREEMENT_DATE_FORMAT.format(date) : '—';
}

export default function LegalAgreementManager({ initialData, initialError }: { initialData: Data | null; initialError?: string }) {
  const [data, setData] = useState<Data | null>(initialData);
  const [editingId, setEditingId] = useState<string | undefined>();
  const [version, setVersion] = useState('');
  const [title, setTitle] = useState('Contrato de Prestación de Servicios Profesionales');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(initialError || '');

  async function importAgreementFile(file?: File) {
    if (!file) return;
    const extension = file.name.toLowerCase().split('.').pop();
    if (!['txt', 'md'].includes(extension || '')) {
      setMessage('Formato no compatible. Por ahora puedes importar archivos .txt o .md; convierte PDF/DOCX a texto antes de importarlos.');
      return;
    }
    if (file.size > 1024 * 1024) {
      setMessage('El archivo supera el límite de 1 MB.');
      return;
    }
    try {
      const imported = await file.text();
      if (imported.trim().length < 100) {
        setMessage('El documento debe contener al menos 100 caracteres.');
        return;
      }
      setContent(imported);
      setMessage('Documento importado al editor. Revísalo antes de guardar el borrador.');
    } catch {
      setMessage('No se pudo leer el archivo seleccionado.');
    }
  }

  function editDraft(draft: Agreement) {
    setEditingId(draft.id);
    setVersion(draft.version);
    setTitle(draft.title);
    setContent(draft.content);
    setMessage('');
  }

  function newDraft() {
    setEditingId(undefined);
    setVersion('');
    setTitle('Contrato de Prestación de Servicios Profesionales');
    setContent(data?.published?.content || '');
    setMessage('');
  }

  async function refresh() {
    const result = await getLegalAgreementAdminData();
    if (result.success) setData(result.data);
    else setMessage(result.error);
  }

  async function save() {
    setBusy(true);
    setMessage('');
    try {
      const result = await saveLegalAgreementDraft({ id: editingId, version, title, content });
      if (!result.success) { setMessage(result.error); return; }
      setMessage('Borrador guardado. El acuerdo publicado no se ha modificado.');
      await refresh();
    } catch {
      setMessage('No se pudo guardar el borrador. Inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  async function approve(id: string) {
    if (!window.confirm('Confirmas que el contenido fue revisado por asesoría jurídica y está listo para publicación?')) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await approveLegalAgreementDraft(id);
      if (!result.success) { setMessage(result.error); return; }
      setMessage('Revisión jurídica registrada. Ya puedes publicar esta versión desde tu cuenta de administrador.');
      await refresh();
    } catch {
      setMessage('No se pudo registrar la revisión jurídica. Inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  async function publish(id: string) {
    if (!window.confirm('Publicar esta versión? Las nuevas aceptaciones deberán quedar asociadas a este texto.')) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await publishLegalAgreementDraft(id);
      if (!result.success) { setMessage(result.error); return; }
      setMessage('Nueva versión publicada. Las versiones anteriores y sus aceptaciones se conservan.');
      setEditingId(undefined);
      await refresh();
    } catch {
      setMessage('No se pudo publicar el acuerdo. Inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6 text-[var(--foreground)]">
      <header>
        <p className="text-sm font-semibold uppercase tracking-widest text-[var(--theme-link)]">Administración</p>
        <h1 className="mt-2 text-3xl font-bold">Acuerdos legales</h1>
        <p className="mt-2 max-w-3xl text-sm text-[var(--text-secondary)]">Edita borradores y publica nuevas versiones. Una versión publicada es inmutable y cada aceptación conserva la versión y el hash del texto aceptado.</p>
      </header>

      {message && <div role="status" className="rounded-xl border border-blue-400/20 bg-blue-500/10 p-4 text-sm text-[var(--theme-link)]">{message}</div>}

      <section className="grid gap-4 md:grid-cols-3">
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--theme-panel)] p-5 md:col-span-2">
          <h2 className="text-lg font-semibold">Versión publicada vigente</h2>
          {data?.published ? <>
            <p className="mt-3 font-medium">{data.published.title} · v{data.published.version}</p>
            <p className="mt-1 break-all text-xs text-[var(--text-tertiary)]">SHA-256: {data.published.contentHash || 'No disponible'}</p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">Publicada: {formatAgreementDate(data.published.publishedAt)}</p>
          </> : <p className="mt-3 text-sm text-[var(--theme-warning)]">No se encontró una versión publicada.</p>}
        </div>
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--theme-panel)] p-5">
          <h2 className="text-lg font-semibold">Aceptaciones registradas</h2>
          <p className="mt-3 text-3xl font-bold">{data?.acceptances ?? '—'}</p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">Registros históricos, todas las versiones</p>
        </div>
      </section>

      <section className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--theme-panel)] p-5">
          <h2 className="text-lg font-semibold">{editingId ? 'Editar borrador' : 'Crear borrador'}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm text-[var(--text-secondary)]">Versión
              <input value={version} onChange={e => setVersion(e.target.value)} placeholder="2026-11-01" className="mt-2 w-full rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 py-2 text-[var(--theme-control-text)] outline-none focus:border-[var(--theme-focus)]" />
            </label>
            <label className="block text-sm text-[var(--text-secondary)]">Título
              <input value={title} onChange={e => setTitle(e.target.value)} className="mt-2 w-full rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 py-2 text-[var(--theme-control-text)] outline-none focus:border-[var(--theme-focus)]" />
            </label>
          </div>
          <label className="block text-sm text-[var(--text-secondary)]">Importar documento (.txt o .md, máximo 1 MB)
            <input type="file" accept=".txt,.md,text/plain,text/markdown" disabled={busy} onChange={event => { void importAgreementFile(event.target.files?.[0]); event.currentTarget.value = ''; }} className="mt-2 block w-full text-sm text-[var(--text-secondary)] file:mr-3 file:rounded-lg file:border-0 file:bg-blue-600 file:px-4 file:py-2 file:font-semibold file:text-white" />
          </label>
          <label className="block text-sm text-[var(--text-secondary)]">Contenido del acuerdo (Markdown sencillo)
            <textarea value={content} onChange={e => setContent(e.target.value)} rows={18} spellCheck className="mt-2 w-full resize-y rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 py-3 font-mono text-sm leading-6 text-[var(--theme-control-text)] outline-none focus:border-[var(--theme-focus)]" placeholder="Escribe el contenido completo del acuerdo…" />
          </label>
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={busy} onClick={save} className="rounded-xl theme-action-primary px-5 py-2.5 text-sm font-semibold disabled:opacity-50">{busy ? 'Procesando…' : 'Guardar borrador'}</button>
            <button type="button" disabled={busy} onClick={newDraft} className="theme-action-secondary rounded-xl px-5 py-2.5 text-sm font-semibold">Nuevo borrador</button>
          </div>
        </div>

        <aside className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--theme-panel)] p-5">
          <h2 className="text-lg font-semibold">Borradores</h2>
          {!data?.drafts.length && <p className="text-sm text-[var(--text-secondary)]">No hay borradores pendientes.</p>}
          {data?.drafts.map(draft => <div key={draft.id} className="space-y-2 rounded-xl border border-[var(--border)] p-3">
            <p className="font-medium">{draft.title}</p>
            <p className="text-xs text-[var(--text-secondary)]">Versión {draft.version}</p>
            {draft.legalReviewedAt && draft.legalReviewedBy
              ? <p className="text-xs text-[var(--theme-success)]">Revisión registrada por {draft.legalReviewedBy} · {formatAgreementDate(draft.legalReviewedAt)}</p>
              : <p className="text-xs text-[var(--theme-warning)]">Pendiente de revisión jurídica</p>}
            <button type="button" disabled={busy} onClick={() => editDraft(draft)} className="theme-action-secondary w-full rounded-lg px-3 py-2 text-sm">Editar borrador</button>
            <button type="button" disabled={busy} onClick={() => approve(draft.id)} className="w-full rounded-lg border border-blue-400/30 px-3 py-2 text-sm font-semibold text-[var(--theme-link)] hover:bg-blue-500/10 disabled:opacity-50">Registrar revisión jurídica</button>
            <button type="button" disabled={busy || !draft.legalReviewedAt || !draft.legalReviewedBy} onClick={() => publish(draft.id)} className="w-full rounded-lg theme-action-success px-3 py-2 text-sm font-semibold disabled:opacity-50">Publicar versión</button>
          </div>)}
          <p className="pt-2 text-xs leading-5 text-[var(--text-tertiary)]">Un solo administrador puede revisar y publicar el acuerdo. La publicación exige una revisión registrada y un contenido íntegro sin cambios posteriores. Cualquier edición invalida la revisión previa. Las versiones publicadas y sus aceptaciones permanecen inmutables.</p>
        </aside>
      </section>
    </main>
  );
}
