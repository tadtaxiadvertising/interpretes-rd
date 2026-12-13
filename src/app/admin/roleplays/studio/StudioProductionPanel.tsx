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
  parts, activeProductionKeys, preparedPartKey, selectedPartKey, localOnly, disabled, onSelectPart, onConfirmNavigation,
}: Props) {
  // A missing receipt is only pending for a known package identity. A prepared
  // package is still active even before its first transfer is recorded.
  const rows = parts.map(part => {
    const key = activeProductionKeys.get(part.key);
    return { part, tracked: Boolean(key), status: key ? productionStatus(key) : undefined, prepared: preparedPartKey === part.key };
  });
  const tracked = rows.filter(item => item.tracked);
  const pending = tracked.filter(item => !item.status && !item.prepared);
  const uncertain = tracked.filter(item => item.status === 'unconfirmed');
  const created = tracked.filter(item => item.status === 'created');
  const prepared = tracked.filter(item => item.prepared && item.status !== 'created' && item.status !== 'unconfirmed');
  const transferred = tracked.filter(item => !item.prepared && item.status === 'transferred');
  const verified = tracked.filter(item => !item.prepared && item.status === 'verified');
  const untrackedCount = parts.length - tracked.length;
  const next = preparedPartKey === null ? pending[0]?.part : undefined;
  return (
    <section aria-label="Seguimiento de producción" className="space-y-2 rounded-lg border border-[var(--border)] p-3">
      <h4 className="text-sm font-semibold text-[var(--foreground)]">Seguimiento de producción</h4>
      <p className="text-xs text-[var(--text-secondary)]">{localOnly ? 'Preparación local.' : 'Preparación en servidor.'} "Creado" significa que al menos una asignación quedó guardada. Con respaldo local activo se conservan los intentos; los archivos preparados no sobreviven a recargar la página. Revisa tus sesiones antes de repetir un intento.</p>
      <p role="status" aria-label="Resumen de producción" className="text-xs text-[var(--text-secondary)]">
        {tracked.length} de {parts.length} partes · {pending.length} pendientes de procesar · {prepared.length} listos para asignar · {transferred.length} transferidos al formulario · {verified.length} verificados · {created.length} confirmados · {uncertain.length} con estado pendiente por confirmar.
      </p>
      {parts.length > 1 && <div className="space-y-1">
        <p className="text-xs font-semibold text-[var(--foreground)]">{created.length} de {parts.length} partes con creación confirmada</p>
        <progress aria-label="Partes con creación confirmada" max={parts.length} value={created.length} className="h-2 w-full accent-[var(--theme-success)]"/>
      </div>}
      {untrackedCount > 0 && <p className="text-xs text-[var(--theme-warning)]">{untrackedCount} {untrackedCount === 1 ? 'parte sin seguimiento' : 'partes sin seguimiento'}. No se puede determinar su estado.</p>}
      {uncertain.length > 0 && <div className="space-y-2 rounded-lg border border-[var(--theme-control-border)] p-3">
        <p className="text-xs font-semibold text-[var(--theme-warning)]">Consulta las sesiones existentes antes de repetir una parte con intento sin confirmar.</p>
        <p className="text-xs text-[var(--text-secondary)]">Mantén el editor abierto. Si no encuentras la sesión asignada, eso no significa que la creación haya fallado. Si tienes una referencia de recuperación, consulta el intento original cuando la función esté disponible.</p>
        <Link href="/admin/roleplays" target="_blank" rel="noopener noreferrer" prefetch={false}
          className="theme-action-secondary inline-flex min-h-11 w-full items-center justify-center rounded-lg px-3 py-2 text-center text-xs font-semibold sm:w-auto">Ver sesiones existentes en una nueva pestaña</Link>
      </div>}
      {transferred.length + verified.length > 0 && <p className="text-xs text-[var(--text-secondary)]">Las partes transferidas o verificadas todavía no tienen creación confirmada.</p>}
      {preparedPartKey !== null && parts.length > 1 && <p className="text-xs text-[var(--text-secondary)]">Hay un paquete listo para asignar. Continúa la asignación antes de elegir otra parte; cambiar de parte puede descartar el paquete temporalmente.</p>}
      <ul className="max-h-64 space-y-1 overflow-y-auto text-xs sm:max-h-40">
        {rows.map(({ part, tracked: hasTracking, status, prepared }) => {
          const label = !hasTracking ? 'Estado desconocido' : status === 'created' ? 'Creación confirmada' : status === 'unconfirmed' ? 'Intento sin confirmar' :
            prepared ? 'Preparado' : status === 'verified' ? 'Importado y verificado' : status === 'transferred' ? 'Transferido' : 'Pendiente';
          return <li key={part.key} className={`flex flex-wrap items-center justify-between gap-2 rounded border p-2 ${selectedPartKey === part.key ? 'border-[var(--theme-link)] bg-[var(--theme-surface-muted)]' : 'border-[var(--border)]'}`}>
            <span>Parte {part.number} · {part.first}–{part.last}{selectedPartKey === part.key && <span className="ml-2 font-semibold text-[var(--theme-link)]">Seleccionada</span>}</span>
            <span className={status === 'created' ? 'text-[var(--theme-success)]' : !hasTracking || status === 'unconfirmed' ? 'text-[var(--theme-warning)]' : 'text-[var(--text-secondary)]'}>{label}</span>
            {!hasTracking && prepared && <span className="text-[var(--text-secondary)]">Paquete disponible sin seguimiento</span>}
            {prepared && (status === 'created' || status === 'unconfirmed') && <span className="text-[var(--text-secondary)]">Nuevo paquete preparado</span>}
            {parts.length > 1 && hasTracking && <button type="button" aria-pressed={selectedPartKey === part.key} disabled={disabled}
              className="theme-action-secondary min-h-11 rounded px-2 py-1 disabled:opacity-50 sm:min-h-0" onClick={() => onSelectPart(part.key)}>Seleccionar parte {part.number}</button>}
          </li>;
        })}
      </ul>
      {parts.length > 1 && !next && preparedPartKey === null && <p className="text-xs text-[var(--text-secondary)]">No hay otra parte pendiente identificada. Revisa los intentos anteriores y las partes sin seguimiento antes de preparar nuevamente.</p>}
      {parts.length > 1 && next && <button type="button" disabled={disabled}
        onClick={() => onSelectPart(next.key)}
        className="theme-action-secondary min-h-11 w-full rounded px-3 py-2 text-xs font-semibold disabled:opacity-50 sm:min-h-0 sm:w-auto">Elegir siguiente parte pendiente ({next.number})</button>}
      <Link href="/admin/roleplays" prefetch={false} onClick={event => { if (!onConfirmNavigation()) event.preventDefault(); }} className="text-xs font-semibold text-[var(--theme-link)] underline">Consultar sesiones existentes</Link>
    </section>

  );
}
