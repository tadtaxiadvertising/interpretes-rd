'use client';

import { useState, type MouseEvent } from 'react';
import Link from 'next/link';
import { Download } from 'lucide-react';
import { ROLEPLAY_MAX_SCENARIOS } from '@/lib/roleplay-limits';
import { formatStudioTime as formatTime } from '@/lib/roleplay-studio/format-time';
import type { StudioPublicationPart } from '@/lib/roleplay-studio/publication-parts';
import type { LocalWavPart } from '@/lib/roleplay-studio/local-wav-assignment';
import StudioProductionPanel from './StudioProductionPanel';

type Part = Pick<StudioPublicationPart<unknown>, 'key' | 'number' | 'first' | 'last' | 'seconds'>;
type WavPart = Pick<LocalWavPart<unknown>, 'key' | 'bytes'>;
export type StudioPreparationProgress = {
  stage: 'convert' | 'plan' | 'cuts' | 'server' | 'receive';
  total: number;
  done?: number;
  part?: number;
};

const preparationLabels: Record<StudioPreparationProgress['stage'], string> = {
  convert: 'Convirtiendo audio en este equipo',
  plan: 'Comprobando compatibilidad del paquete',
  cuts: 'Preparando cortes de audio locales',
  server: 'Enviando audio y preparando el paquete en servidor',
  receive: 'Recibiendo paquete del servidor',
};

type Props = {
  guidedStep?: 'prepare' | 'assign';
  segmentCount: number;
  expandedEditor: boolean;
  publicationPlan: { parts: Part[]; issue: string | null };
  currentWavPlan: { parts: WavPart[]; issue: string | null } | null;
  selectedPublicationPart?: Part;
  hasAudio: boolean;
  duration: number;
  sourceRequiresLocal: boolean;
  hasCompound: boolean;
  allowServerZipExport: boolean;
  localOnly: boolean;
  wavSource: boolean;
  localMp3Eligible: boolean;
  convertedMp3Bytes: number | null;
  busy: boolean;
  preparationProgress?: StudioPreparationProgress | null;
  onCancelPreparation?: () => void;
  draftBusy: boolean;
  analyzingSilences: boolean;
  activeProductionKeys: ReadonlyMap<string, string> | null;
  readyAssignment: { token: string; partKey?: string } | null;
  onSelectPart: (key: string) => void;
  onSaveDraft: () => void;
  onDownloadPart: () => void;
  onChangeMode: (mode: 'local' | 'server') => void;
  onReleaseMp3: () => void;
  onEnableMp3: () => void;
  onPrepareReviewedMp3?: () => void;
  onPrepareLocal: () => void;
  onPrepareServer: () => void;
  onDownload: () => void;
  onConfirmNavigation: () => boolean;
  onContinue: (event: MouseEvent<HTMLAnchorElement>) => void;
};

/** Presentation only: no audio files, provider calls, or editorial mutation. */
export default function StudioFinalizationPanel({
  guidedStep, segmentCount, expandedEditor, publicationPlan, currentWavPlan, selectedPublicationPart,
  hasAudio, duration, sourceRequiresLocal, hasCompound, allowServerZipExport, localOnly, wavSource,
  localMp3Eligible, convertedMp3Bytes, busy, preparationProgress, onCancelPreparation, draftBusy, analyzingSilences, activeProductionKeys, readyAssignment,
  onSelectPart, onSaveDraft, onDownloadPart, onChangeMode, onReleaseMp3, onEnableMp3, onPrepareReviewedMp3,
  onPrepareLocal, onPrepareServer, onDownload, onConfirmNavigation, onContinue,
}: Props) {
  const [alternativeOptionsOpen, setAlternativeOptionsOpen] = useState(false);
  const sourceReady = hasAudio && duration > 0;
  // Assignment is a presentation state only, and requires a live package.
  const assignmentOnly = guidedStep === 'assign' && Boolean(readyAssignment);
  // All part selectors share this guard, including the production panel.
  // A prepared package is ephemeral; changing its part requires consent.
  const selectPart = (key: string) => {
    if (key === (selectedPublicationPart?.key ?? '')) return;
    if (busy || draftBusy || analyzingSilences || !sourceReady) return;
    if (readyAssignment?.partKey && key !== readyAssignment.partKey &&
        !window.confirm('Cambiar de parte descartará el paquete temporal preparado. Se conservarán la grabación y las intervenciones. ¿Continuar?')) return;
    onSelectPart(key);
  };
  const preparationBlocked = !sourceReady || busy || draftBusy || analyzingSilences;
  // A project may exceed the duration or WAV byte budget even with 25 or fewer turns.
  const needsParts = segmentCount > ROLEPLAY_MAX_SCENARIOS || publicationPlan.parts.length > 1;
  const missingPart = needsParts && !selectedPublicationPart;
  const serverBlocked = preparationBlocked || !segmentCount || Boolean(publicationPlan.issue) || missingPart;
  const directPreparationAvailable = !localOnly || wavSource || localMp3Eligible;
  const localPlanRecommended = localOnly && (!directPreparationAvailable ||
    (wavSource && Boolean(currentWavPlan && (currentWavPlan.issue || !currentWavPlan.parts.length))));
  const partDownloadRecommended = !readyAssignment && needsParts &&
    localPlanRecommended;
  const downloadRecommended = !readyAssignment && localPlanRecommended && segmentCount > 0 &&
    !needsParts;
  // Keep the fallback visible when direct preparation is unavailable or
  // the project needs special handling. Only the ordinary guided path folds it.
  const foldAlternativeOptions = guidedStep === 'prepare' && sourceReady && segmentCount > 0 &&
    directPreparationAvailable && !localPlanRecommended && !needsParts && !hasCompound && !publicationPlan.issue;
  const nextStep = !hasAudio || duration <= 0
    ? 'Selecciona una grabación válida para empezar.'
    : busy ? 'Hay una preparación en curso. Espera a que termine antes de continuar.'
      : draftBusy ? 'Se está verificando el proyecto.'
        : analyzingSilences ? 'Finaliza el análisis de pausas antes de preparar el paquete.'
          : !segmentCount ? 'Añade al menos una intervención y revisa sus cortes.'
            : readyAssignment ? 'El paquete está preparado. Continúa a asignación para elegir el destinatario.'
              : publicationPlan.issue
                ? 'Guarda el borrador ampliado y revisa la incidencia del plan de publicación antes de preparar las partes.'
                : !localOnly ? (needsParts
                ? (missingPart ? 'Selecciona una parte para preparar o descargar su paquete.' : `Prepara la parte ${selectedPublicationPart!.number} para asignación o descarga su ZIP. El original se enviará al servidor.`)
                : 'Revisa los cortes y pulsa «Preparar para asignación». El original se enviará al servidor.')
                : wavSource ? (!currentWavPlan
                  ? 'Calculando la compatibilidad y el tamaño de los cortes WAV.'
                  : currentWavPlan.issue || !currentWavPlan.parts.length
                    ? (needsParts
                      ? 'Selecciona una parte y descarga su plan JSON para utilizar el exportador de escritorio.'
                      : 'Guarda el plan JSON y utiliza el exportador de escritorio para preparar los cortes.')
                    : currentWavPlan.parts.length > 1 && !selectedPublicationPart
                      ? 'Selecciona una parte del roleplay antes de preparar sus cortes WAV.'
                      : 'Prepara los cortes WAV locales para continuar a asignación sin descargar un ZIP.')
                  : localMp3Eligible
                    ? onPrepareReviewedMp3
                      ? 'Convierte y prepara el MP3 revisado en un paso, sin subir el original. Si no cabe en un paquete, elige una parte.'
                      : 'Habilita el procesamiento local MP3 para preparar los cortes sin subir el original.'
                    : needsParts
                      ? 'Selecciona una parte y descarga su plan JSON para utilizar el exportador de escritorio.'
                      : 'Descarga el plan local JSON y utiliza el exportador de escritorio junto con la grabación original.';
  return (
    <>
    <h3 className="border-t border-[var(--border)] pt-2 text-base font-semibold text-[var(--foreground)]">Preparar paquete del roleplay</h3>
    <div role="status" aria-label="Siguiente paso de preparación" className="rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-surface-muted)] p-2.5 text-sm text-[var(--foreground)]">
      <p className="font-semibold">Siguiente paso</p>
      <p className="mt-1 text-xs leading-5 text-[var(--text-secondary)]">{nextStep}</p>
    </div>
    {busy && preparationProgress && (
      <section aria-label="Progreso de preparación" className="space-y-3 rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-panel)] p-3">
        <div role="status" aria-live="polite">
          <p className="text-sm font-semibold text-[var(--foreground)]">{preparationLabels[preparationProgress.stage]}</p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">{preparationProgress.part ? `Parte ${preparationProgress.part} · ` : ''}{preparationProgress.total} intervenciones</p>
          {preparationProgress.stage === 'cuts' && <p className="text-xs tabular-nums text-[var(--foreground)]">{preparationProgress.done ?? 0} de {preparationProgress.total} cortes preparados</p>}
        </div>
        {preparationProgress.stage === 'cuts'
          ? <progress aria-label="Cortes preparados" max={Math.max(1,preparationProgress.total)} value={Math.min(preparationProgress.total,Math.max(0,preparationProgress.done ?? 0))} className="h-2 w-full accent-[var(--theme-link)]"/>
          : <progress aria-label="Procesamiento en curso" className="h-2 w-full accent-[var(--theme-link)]"/>}
        {onCancelPreparation && <button type="button" onClick={onCancelPreparation} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Cancelar preparación</button>}
        <p className="text-xs text-[var(--text-secondary)]">{preparationProgress.stage === 'server' || preparationProgress.stage === 'receive' ? 'No hay un porcentaje remoto disponible. Cancelar detiene la espera en este navegador; el servidor podría seguir procesando.' : 'Cancelar conserva el proyecto maestro y sus intervenciones.'}</p>
      </section>
    )}
    <div hidden={assignmentOnly} className="space-y-3">
    {needsParts && <div role="status" className="rounded-lg border border-[var(--border)] p-3 text-sm text-[var(--theme-warning)]">
      {segmentCount > ROLEPLAY_MAX_SCENARIOS ? `Este proyecto supera el máximo publicable de ${ROLEPLAY_MAX_SCENARIOS} intervenciones.` : 'Este proyecto necesita varias partes por duración o tamaño del audio.'} El proyecto maestro se conserva intacto. Selecciona la parte que quieres publicar.
      <button type="button" disabled={preparationBlocked} onClick={onSaveDraft} className="ml-2 rounded-lg theme-action-secondary px-3 py-2">Guardar borrador ampliado</button>
    </div>}
    {segmentCount > 0 && (expandedEditor || needsParts) && (
      <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3">
        <h4 className="text-sm font-semibold text-[var(--foreground)]">Preparar roleplays por partes</h4>
        <p className="text-xs text-[var(--text-secondary)]">Se proponen partes cronológicas de hasta {ROLEPLAY_MAX_SCENARIOS} intervenciones y 15 minutos de audio cada una. {currentWavPlan && !currentWavPlan.issue ? 'Para WAV también se aplica el máximo de 16 MiB por transferencia, incluido el manifiesto.' : 'Prepara únicamente la parte elegida; también puedes guardar su plan JSON local.'} El proyecto completo no se modifica.</p>
        {publicationPlan.issue ? <p role="alert" className="text-xs text-[var(--theme-warning)]">{publicationPlan.issue}</p> : <>
          <label className="block text-sm text-[var(--foreground)]">Parte del roleplay
            <select value={selectedPublicationPart?.key ?? ''} disabled={preparationBlocked}
              onChange={event => selectPart(event.currentTarget.value)}
              className="mt-1 min-h-11 w-full min-w-0 rounded-lg border sm:min-h-0 border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] p-2 text-[var(--theme-control-text)]">
              <option value="">Selecciona una parte ({publicationPlan.parts.length} disponibles)</option>
              {publicationPlan.parts.map(part => {
                const wavPart = currentWavPlan?.parts.find(item => item.key === part.key);
                return <option key={part.key} value={part.key}>Parte {part.number} · intervenciones {part.first}–{part.last} · {formatTime(part.seconds)}{wavPart ? ' · ' + (wavPart.bytes/(1024*1024)).toFixed(2) + ' MiB' : ''}</option>;
              })}
            </select>
          </label>
          {selectedPublicationPart && <p role="status" className="text-xs font-semibold text-[var(--foreground)]">Parte {selectedPublicationPart.number} de {publicationPlan.parts.length} · {selectedPublicationPart.last-selectedPublicationPart.first+1} intervenciones · {formatTime(selectedPublicationPart.seconds)}</p>}
          <button type="button" disabled={!selectedPublicationPart || preparationBlocked || Boolean(publicationPlan.issue)}
            onClick={onDownloadPart}
            className={`min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50 ${partDownloadRecommended ? 'theme-action-primary' : 'theme-action-secondary'}`}>Descargar parte seleccionada (JSON local)</button>
        </>}
      </div>
    )}

      {hasAudio && duration > 0 && !sourceRequiresLocal && !hasCompound && (
        <fieldset disabled={preparationBlocked} aria-label="Modo de exportación del MP3" className="rounded-lg border border-[var(--border)] bg-[var(--theme-surface-muted)] p-2.5">
          <legend className="px-1 text-sm font-semibold text-[var(--foreground)]">Dónde preparar los cortes</legend>
          <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex min-w-0 items-start gap-2 rounded-md border border-[var(--theme-control-border)] p-2 text-sm text-[var(--theme-info)]">
            <input type="radio" name="studio-export-location"
              checked={!allowServerZipExport}
              onChange={() => onChangeMode('local')}
              className="mt-1 accent-cyan-400"/>
            Local (predeterminado): no subir el MP3.
          </label>
          <label className="flex min-w-0 items-start gap-2 rounded-md border border-[var(--theme-control-border)] p-2 text-sm text-[var(--foreground)]">
            <input type="radio" name="studio-export-location"
              checked={allowServerZipExport}
              onChange={() => onChangeMode('server')}
              className="mt-1 accent-blue-400"/>
            Servidor (opcional): el MP3 se subirá al exportar y consumirá recursos de la plataforma.
          </label>
          </div>
        </fieldset>
      )}
    </div>
    {directPreparationAvailable && (
      <div className="space-y-2 rounded-lg border border-[var(--border)] p-2.5">
        <h3 className="font-semibold text-[var(--foreground)]">Continuar a la asignación sin descargar ZIP</h3>
        {hasAudio && duration > 0 && segmentCount > 0 && !localPlanRecommended && !(needsParts && !selectedPublicationPart) && <p className="text-xs font-semibold text-[var(--theme-info)]">{readyAssignment ? 'Paquete preparado' : 'Ruta recomendada para esta grabación'}</p>}
        <p className="text-xs text-[var(--text-secondary)]">{localOnly ? 'El original no se sube; los cortes se subirán al crear el roleplay.' : 'Se procesará el MP3 en el servidor según la opción autorizada.'} No se creará ninguna sesión hasta confirmar el destinatario.</p>
        <p className="text-xs text-[var(--text-secondary)]">El paquete es temporal. Continúa en esta pestaña y guarda el proyecto original antes de salir.</p>
        <div hidden={assignmentOnly} className="space-y-2">
        {localOnly && <details className="text-xs text-[var(--text-secondary)]">
          <summary className="cursor-pointer font-medium text-[var(--theme-link)]">Formatos y límites de preparación local</summary>
          <p className="mt-1">WAV PCM de 16 bits compatible o MP3 corto convertido localmente. Hasta 16 MiB por transferencia.</p>
        </details>}
        {convertedMp3Bytes !== null && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
            <span>Copia WAV temporal: {(convertedMp3Bytes/(1024*1024)).toFixed(2)} MiB. {localOnly ? 'Se conserva para preparar otras partes sin reconvertir.' : 'No se utiliza en modo servidor; puedes liberarla o conservarla para volver al modo local.'}</span>
            <button type="button" onClick={onReleaseMp3} disabled={busy || draftBusy || analyzingSilences}
              className="rounded-lg theme-action-secondary px-3 py-2 font-semibold disabled:opacity-50">Liberar copia WAV temporal</button>
          </div>
        )}
        {wavSource && segmentCount > 0 && !currentWavPlan && <p role="status" className="text-xs text-[var(--text-secondary)]">Calculando tamaño de los cortes WAV…</p>}
        {currentWavPlan && !currentWavPlan.issue && <p className="text-xs text-[var(--text-secondary)]">{currentWavPlan.parts.length} {currentWavPlan.parts.length === 1 ? 'paquete compatible' : 'paquetes compatibles'} · {((currentWavPlan.parts.reduce((sum,part) => sum + part.bytes,0))/(1024*1024)).toFixed(2)} MiB en total. Se prepara solo el paquete elegido.</p>}
        {currentWavPlan?.issue && <p role="alert" className="text-xs text-[var(--theme-warning)]">{currentWavPlan.issue} Puedes conservar el plan JSON y usar el exportador local.</p>}
        </div>
        {activeProductionKeys && activeProductionKeys.size > 0 && (
          <StudioProductionPanel parts={publicationPlan.parts} activeProductionKeys={activeProductionKeys}
            preparedPartKey={readyAssignment ? readyAssignment.partKey ?? (publicationPlan.parts.length === 1 ? publicationPlan.parts[0].key : null) : null}
            localOnly={localOnly} selectedPartKey={selectedPublicationPart?.key ?? null} disabled={preparationBlocked}
            onSelectPart={selectPart} onConfirmNavigation={onConfirmNavigation}/>
        )}
        {readyAssignment && (!activeProductionKeys || !activeProductionKeys.has(readyAssignment.partKey ?? publicationPlan.parts[0]?.key ?? '')) && <p className="text-xs text-[var(--theme-warning)]">Seguimiento no disponible para este paquete. Puedes continuar, pero verifica las sesiones existentes para evitar duplicados.</p>}
        {readyAssignment ? (guidedStep==='prepare' ? <p role="status" className="text-sm font-semibold text-[var(--theme-success)]">Paquete listo. Avanza al paso de asignación cuando hayas comprobado los datos.</p> : (
          <Link href={'/admin/roleplays/new?studioTransfer=' + encodeURIComponent(readyAssignment.token)}
            prefetch={false}
            onClick={onContinue}
            className="inline-flex min-h-11 w-full items-center justify-center rounded-xl theme-action-primary px-4 py-2 font-semibold sm:w-auto">Continuar a asignación</Link>
        )) : localOnly ? (
          <div className="flex flex-wrap gap-2">
            {localMp3Eligible && !wavSource && onPrepareReviewedMp3 && <button type="button" disabled={preparationBlocked || !segmentCount} onClick={onPrepareReviewedMp3}
              className="min-h-11 w-full rounded-xl theme-action-primary px-4 py-2 sm:w-auto font-semibold disabled:opacity-50">Convertir y preparar MP3 local</button>}
            {localMp3Eligible && !wavSource && <button type="button" disabled={preparationBlocked || !segmentCount} onClick={onEnableMp3}
              className={`min-h-11 w-full rounded-xl px-4 py-2 sm:min-h-0 sm:w-auto font-semibold disabled:opacity-50 ${onPrepareReviewedMp3 ? 'theme-action-secondary' : 'theme-action-primary'}`}>Habilitar procesamiento local MP3 (WAV 24 kHz)</button>}
            {wavSource && <button type="button" onClick={onPrepareLocal}
              disabled={preparationBlocked || !segmentCount || !currentWavPlan || Boolean(currentWavPlan.issue) || !currentWavPlan.parts.length || (currentWavPlan.parts.length > 1 && !selectedPublicationPart)}
              className={`min-h-11 w-full rounded-xl px-4 py-2 sm:min-h-0 sm:w-auto font-semibold disabled:opacity-50 ${localPlanRecommended ? 'theme-action-secondary' : 'theme-action-primary'}`}>{currentWavPlan && currentWavPlan.parts.length > 1 && selectedPublicationPart ? `Preparar parte ${selectedPublicationPart.number} en WAV local` : 'Preparar WAV local para asignación'}</button>}
          </div>
        ) : <button type="button" onClick={onPrepareServer}
            disabled={serverBlocked}
            className="min-h-11 w-full rounded-xl theme-action-primary px-4 py-2 sm:min-h-0 sm:w-auto font-semibold disabled:opacity-50">{needsParts && selectedPublicationPart ? `Preparar parte ${selectedPublicationPart.number} para asignación` : 'Preparar para asignación'}</button>}
      </div>
    )}
    <div hidden={assignmentOnly} className="space-y-3">
    {foldAlternativeOptions && <button type="button" aria-expanded={alternativeOptionsOpen}
      aria-controls="studio-alternative-export-options" onClick={() => setAlternativeOptionsOpen(previous => !previous)}
      className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">
      {alternativeOptionsOpen ? 'Ocultar opciones alternativas de exportación' : 'Mostrar opciones alternativas de exportación'}
    </button>}
    <div id="studio-alternative-export-options" hidden={foldAlternativeOptions && !alternativeOptionsOpen} className="space-y-3">
    <section aria-label="Descarga del plan o paquete" className="space-y-2 rounded-lg border border-[var(--border)] p-2.5">
      <h3 className="text-sm font-semibold text-[var(--foreground)]">{downloadRecommended ? 'Preparar con el exportador de escritorio' : 'Alternativa: descargar plan o paquete'}</h3>
      <p className="text-xs text-[var(--text-secondary)]">{localOnly ? 'El plan JSON no contiene la grabación. Conserva ambos archivos para preparar los cortes en tu equipo.' : 'El ZIP incluye los cortes y el manifiesto. La exportación envía la grabación original al servidor.'}</p>
    {needsParts && <p className="text-xs text-[var(--text-secondary)]">{localOnly ? 'Usa el plan JSON de la parte elegida. El proyecto maestro se guarda por separado.' : missingPart ? 'Selecciona una parte para habilitar la descarga del ZIP.' : `Se exportará únicamente la parte ${selectedPublicationPart!.number}, sin cambiar el proyecto maestro.`}</p>}
    <button type="button" onClick={onDownload} disabled={localOnly ? preparationBlocked || !segmentCount || needsParts : serverBlocked}
      className={`inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 py-2 font-semibold sm:w-auto ${downloadRecommended ? 'theme-action-primary' : 'theme-action-secondary'}`}>
      <Download size={18} /> {busy
        ? 'Procesando segmentos…'
        : draftBusy ? 'Verificando proyecto…'
          : localOnly ? 'Descargar plan local de cortes (JSON)' : needsParts && selectedPublicationPart ? `Exportar parte ${selectedPublicationPart.number} (ZIP, envía MP3 al servidor)` : 'Exportar MP3 + manifiesto ZIP (envía MP3 al servidor)'}
    </button>
    </section>
      {localOnly && duration > 0 && (
        <div className="rounded-lg border border-cyan-400/20 bg-cyan-400/5 px-3 py-2 text-xs leading-5 text-[var(--theme-info)]">
          {hasCompound && (
            <p className="mb-2 font-semibold text-[var(--theme-warning)]">
              Proyecto compuesto v2: la exportación local se ha activado automáticamente.
              Usa un exportador actualizado para que el MP3 omita las pausas; la grabación no se envía al servidor.
            </p>
          )}
          <strong>Preparación local:</strong> {wavSource || localMp3Eligible ? 'puedes preparar cortes compatibles sin subir la grabación ni descargar un ZIP.' : 'utiliza el exportador de escritorio sin subir la grabación.'}
          <details className="mt-2 rounded border border-cyan-300/15 px-2 py-1">
            <summary className="cursor-pointer font-semibold">Alternativa: guardar JSON y usar el exportador de escritorio</summary>
            <p className="mt-2">El JSON no contiene audio ni video. Paso 1: guarda el proyecto JSON. Paso 2: genera el ZIP junto a la grabación original. Paso 3: importa el ZIP desde «Crear roleplay».</p>
          <a
            href="https://github.com/tadtaxiadvertising/interpretes-rd/blob/main/tools/roleplay-studio-desktop/README.md"
            target="_blank" rel="noopener noreferrer"
            className="mt-1 inline-block font-semibold text-[var(--theme-info)] underline underline-offset-2">
            Cómo obtener el exportador local actualizado
          </a>
          <details className="mt-2 rounded border border-cyan-300/15 px-2 py-1">
            <summary className="cursor-pointer font-semibold">Cómo generar el ZIP sin subir el original</summary>
            <p className="mt-2">
              Opción con interfaz gráfica: cuando el mantenedor haya generado y verificado
              la aplicación de escritorio, ábrela y pulsa «Elegir grabación + JSON».
              Selecciona ambos archivos una vez: se propondrá un nombre ZIP disponible.
              Pulsa «Generar ZIP local»; no requiere comandos ni subir la grabación.
            </p>
            <details className="mt-2 rounded border border-cyan-300/15 px-2 py-1">
              <summary className="cursor-pointer">Alternativa técnica con Node.js</summary>
              <p className="mt-1">En un equipo con el repositorio instalado, ejecuta:</p>
              <code className="mt-1 block break-all rounded bg-[var(--theme-surface-muted)] p-2 text-[11px] text-[var(--foreground)]">
                node scripts/export-studio-long-local.mjs --source llamada.mp4 --project roleplay-studio-proyecto-largo.json --output roleplay-studio.zip
              </code>
            </details>
          </details>
          </details>
        </div>
      )}
    </div>
    </div>
    </>
  );
}
