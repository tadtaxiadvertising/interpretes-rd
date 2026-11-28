'use client';

import Link from 'next/link';
import { productionStatus } from '@/lib/roleplay-studio/production-tracking';
import type { StudioPublicationPart } from '@/lib/roleplay-studio/publication-parts';

type Props = {
  parts: Pick<StudioPublicationPart<unknown>, 'key' | 'number' | 'first' | 'last'>[];
  activeProductionKeys: ReadonlyMap<string, string>;
  preparedPartKey: string | null;
  selectedPartKey?: string | null;
  localOnly: boolean;
  disabled: boolean;
  onSelectPart: (key: string) => void;
  onConfirmNavigation: () => boolean;
};

/** Advisory progress only. The parent owns package identity and handoff. */
export default function StudioProductionPanel({
  parts, activeProductionKeys, preparedPartKey, selectedPartKey = null, localOnly, disabled, onSelectPart, onConfirmNavigation,
}: Props) {
  // A missing receipt is only pending for a known package identity. A prepared
  // package is still active even before its first transfer is recorded.
  const tracked = parts.flatMap(part => {
    const key = activeProductionKeys.get(part.key);
    return key ? [{ part, status: productionStatus(key), prepared: preparedPartKey === part.key }] : [];
  });
  const pending = tracked.filter(item => !item.status && !item.prepared);
  const uncertain = tracked.filter(item => item.status === 'unconfirmed');
  const created = tracked.filter(item => item.status === 'created');
  const prepared = tracked.filter(item => item.prepared && item.status !== 'created' && item.status !== 'unconfirmed');
  const transferred = tracked.filter(item => !item.prepared && item.status === 'transferred');
  const verified = tracked.filter(item => !item.prepared && item.status === 'verified');
  const untrackedCount = parts.length - tracked.length;
  const selectedPending = pending.some(item => item.part.key === selectedPartKey);
  const next = preparedPartKey === null && !selectedPending ? pending[0]?.part : undefined;
  return (
    <section aria-label="Seguimiento de producción" className="space-y-2 rounded-lg border border-[var(--border)] p-3">
      <h4 className="text-sm font-semibold text-[var(--foreground)]">Seguimiento de producción</h4>
      <p className="text-xs text-[var(--text-secondary)]">Registro orientativo. Una creación confirmada significa al menos una asignación, no que todos los destinatarios la hayan recibido. Con respaldo local activo se conservan los intentos y creaciones confirmadas; los archivos preparados no sobreviven a una recarga. Consulta las sesiones existentes antes de repetir.</p>
      <p role="status" aria-label="Resumen de producción" className="text-xs text-[var(--text-secondary)]">
        {tracked.length} de {parts.length} partes con seguimiento · {pending.length} pendientes · {prepared.length} preparados · {transferred.length} transferidos · {verified.length} verificados · {created.length} con creación confirmada · {uncertain.length} sin confirmar.
      </p>
      {untrackedCount > 0 && <p className="text-xs text-[var(--theme-warning)]">{untrackedCount} {untrackedCount === 1 ? 'parte sin seguimiento disponible' : 'partes sin seguimiento disponible'}. No se puede deducir su estado de creación.</p>}
      {uncertain.length > 0 && <div className="space-y-2 rounded-lg border border-[var(--theme-control-border)] p-3">
        <p className="text-xs font-semibold text-[var(--theme-warning)]">Consulta las sesiones existentes antes de repetir una parte con intento sin confirmar.</p>
        <p className="text-xs text-[var(--text-secondary)]">Conserva el editor abierto. Busca al destinatario de la asignación original; si no encuentras la sesión, eso no demuestra que la creación haya fallado. Si conservas una referencia de recuperación, consulta el intento original cuando esa función esté disponible.</p>
        <Link href="/admin/roleplays" target="_blank" rel="noopener noreferrer" prefetch={false}
          className="theme-action-secondary inline-flex min-h-11 w-full items-center justify-center rounded-lg px-3 py-2 text-center text-xs font-semibold sm:w-auto">Consultar sesiones sin salir de Audio Studio (nueva pestaña)</Link>
      </div>}
      {transferred.length + verified.length > 0 && <p className="text-xs text-[var(--text-secondary)]">Las partes transferidas o verificadas todavía no tienen creación confirmada.</p>}
      {preparedPartKey !== null && localOnly && parts.length > 1 && <p className="text-xs text-[var(--text-secondary)]">Hay un paquete preparado. Continúa a asignación antes de elegir otra parte; cambiar de parte puede descartar el paquete temporal.</p>}
      <ul className="max-h-64 space-y-1 overflow-y-auto text-xs sm:max-h-40">
        {tracked.map(({ part, status, prepared }) => {
          const label = status === 'created' ? 'Creación confirmada' : status === 'unconfirmed' ? 'Intento sin confirmar' :
            prepared ? 'Preparado' : status === 'verified' ? 'Importado y verificado' : status === 'transferred' ? 'Transferido' : 'Pendiente';
          return <li key={part.key} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border)] p-2">
            <span>Parte {part.number} · {part.first}–{part.last}{selectedPartKey === part.key && ' · Seleccionada'}</span>
            <span className={status === 'created' ? 'text-[var(--theme-success)]' : status === 'unconfirmed' ? 'text-[var(--theme-warning)]' : 'text-[var(--text-secondary)]'}>{label}</span>
            {prepared && (status === 'created' || status === 'unconfirmed') && <span className="text-[var(--text-secondary)]">Nuevo paquete preparado</span>}
            {localOnly && parts.length > 1 && <button type="button" disabled={disabled}
              className="theme-action-secondary min-h-11 rounded px-2 py-1 disabled:opacity-50 sm:min-h-0" onClick={() => onSelectPart(part.key)}>Seleccionar parte {part.number}</button>}
          </li>;
        })}
      </ul>
      {localOnly && parts.length > 1 && selectedPending && preparedPartKey === null && <p className="text-xs font-semibold text-[var(--theme-info)]">La parte seleccionada está pendiente. Puedes preparar sus cortes cuando estén revisados.</p>}
      {localOnly && parts.length > 1 && next && <button type="button" disabled={disabled}
        onClick={() => onSelectPart(next.key)}
        className="theme-action-secondary min-h-11 w-full rounded px-3 py-2 text-xs font-semibold disabled:opacity-50 sm:min-h-0 sm:w-auto">Elegir siguiente parte pendiente ({next.number})</button>}
      <Link href="/admin/roleplays" prefetch={false} onClick={event => { if (!onConfirmNavigation()) event.preventDefault(); }} className="text-xs font-semibold text-[var(--theme-link)] underline">Consultar sesiones existentes</Link>
    </section>

  );
}
