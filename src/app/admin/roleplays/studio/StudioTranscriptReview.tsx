'use client';

import type { Dispatch, SetStateAction } from 'react';
import type { TimedTranscriptCue } from '@/lib/roleplay-studio/transcript';
import type { LocalVadSnapshot } from '@/lib/roleplay-studio/local-vad';
import { conflictingSelectedTimedCueIndices, cueTrimActivityHint, proposeSelectedCueEdgeTrim, removedCueEdge, type TimedCueReviewSummary } from '@/lib/roleplay-studio/cue-review-summary';
import { STUDIO_MAX_EDITOR_SEGMENTS } from '@/lib/roleplay-studio/draft';
import { formatStudioTime as formatTime } from '@/lib/roleplay-studio/format-time';
import { classifyImportedSpeaker, studioEditorialProfile, hasStudioProfileLanguageMismatch } from '@/lib/roleplay-studio/speaker-profiles';

export type StudioTranscriptReviewProps = {
  reviewCues: readonly TimedTranscriptCue[];
  chosenCueIndices: readonly number[];
  editorLimit: number;
  expandedEditor: boolean;
  cueSearch: string;
  setCueSearch: (value: string) => void;
  setCuePage: Dispatch<SetStateAction<number>>;
  showOnlySelectedCues: boolean;
  setShowOnlySelectedCues: (value: boolean) => void;
  showCueReviewAlertsOnly: boolean;
  setShowCueReviewAlertsOnly: (value: boolean) => void;
  completeFilteredCueSelection: (indices: number[]) => void;
  visibleCues: readonly { cue: TimedTranscriptCue; index: number }[];
  expandCueProject: () => void;
  restoreBalancedCueSuggestion: () => void;
  clearCueSelection: () => void;
  filteredCueEntries: readonly { cue: TimedTranscriptCue; index: number }[];
  currentCuePage: number;
  CUES_PER_PAGE: number;
  pageCount: number;
  overlappingSelectedCues: readonly number[];
  duration: number;
  localVadSnapshot: LocalVadSnapshot | null;
  toggleCueSelection: (index: number) => void;
  previewSubtitleCue: (cue: Pick<TimedTranscriptCue, 'start' | 'end'>, index: number, adjusted?: boolean | 'removed') => void;
  previewingId: string | null;
  applyCueEdgeTrim: (index: number) => void;
  keepCueAndRemoveConflicts: (index: number) => void;
  lastCueTrim: { index: number; before: TimedTranscriptCue; after: TimedTranscriptCue } | null;
  undoCueEdgeTrim: () => void;
  cueSelectionStatus: { issue: string | null; seconds: number };
  cueReviewSummary: TimedCueReviewSummary;
  selectedCueReviewAlerts: number;
  applyCueSelection: () => void;
};

/** Presentation only; the editor owns selection, playback and confirmation. */
export default function StudioTranscriptReview({
  reviewCues,
  chosenCueIndices,
  editorLimit,
  expandedEditor,
  cueSearch,
  setCueSearch,
  setCuePage,
  showOnlySelectedCues,
  setShowOnlySelectedCues,
  showCueReviewAlertsOnly,
  setShowCueReviewAlertsOnly,
  completeFilteredCueSelection,
  visibleCues,
  expandCueProject,
  restoreBalancedCueSuggestion,
  clearCueSelection,
  filteredCueEntries,
  currentCuePage,
  CUES_PER_PAGE,
  pageCount,
  overlappingSelectedCues,
  duration,
  localVadSnapshot,
  toggleCueSelection,
  previewSubtitleCue,
  previewingId,
  applyCueEdgeTrim,
  keepCueAndRemoveConflicts,
  lastCueTrim,
  undoCueEdgeTrim,
  cueSelectionStatus,
  cueReviewSummary,
  selectedCueReviewAlerts,
  applyCueSelection,
}: StudioTranscriptReviewProps) {
  return (
    <section id="studio-transcript-review" tabIndex={-1} aria-labelledby="studio-transcript-review-heading" className="min-w-0 scroll-mt-6 space-y-4 rounded-2xl border border-amber-400/25 bg-amber-400/5 p-3 sm:p-5">
          <h2 id="studio-transcript-review-heading" className="text-lg font-bold text-[var(--foreground)]">Seleccionar turnos de la transcripción</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            Hay {reviewCues.length} turnos disponibles y {chosenCueIndices.length} seleccionados
            (máximo {editorLimit}{expandedEditor ? ' en edición' : ''}). La propuesta abarca distintos momentos de la grabación.
            Escucha y ajusta los turnos; después pulsa «Aplicar» para revisar hablantes e idiomas.
            Tus cortes actuales no se reemplazan sin confirmación.
          </p>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
            <input type="search" aria-label="Buscar turnos en transcripción"
              value={cueSearch} placeholder="Buscar texto, hablante o número…"
              onChange={event => { setCueSearch(event.currentTarget.value); setCuePage(0); }}
              className="min-h-11 w-full min-w-0 rounded-md border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 py-2 text-sm text-[var(--theme-control-text)] placeholder:text-[var(--text-tertiary)] sm:w-auto sm:flex-1"/>
            <label className="flex min-h-11 shrink-0 items-center gap-2 px-1">
              <input type="checkbox" checked={showOnlySelectedCues}
                onChange={event => { setShowOnlySelectedCues(event.currentTarget.checked); setShowCueReviewAlertsOnly(false); setCuePage(0); }}
                className="h-5 w-5 accent-amber-400"/>
              Solo seleccionados
            </label>
            <button type="button"
              onClick={() => completeFilteredCueSelection(visibleCues.map(entry => entry.index))}
              disabled={visibleCues.length === 0 || chosenCueIndices.length >= editorLimit}
              className="min-h-11 rounded border border-amber-300/30 px-2 py-1 text-xs font-semibold text-[var(--theme-warning)] disabled:opacity-40">
              Completar con turnos compatibles de esta página
            </button>
            <button type="button" onClick={expandCueProject}
              disabled={chosenCueIndices.length >= STUDIO_MAX_EDITOR_SEGMENTS}
              className="min-h-11 rounded border border-[var(--border)] px-2 py-1 text-xs font-semibold text-[var(--theme-link)] disabled:opacity-40">
              Ampliar selección compatible (hasta {STUDIO_MAX_EDITOR_SEGMENTS})
            </button>
            <button type="button" onClick={restoreBalancedCueSuggestion}
              disabled={reviewCues.length === 0}
              className="min-h-11 rounded border border-blue-300/30 px-2 py-1 text-xs font-semibold text-[var(--theme-link)] disabled:opacity-40">
              Recuperar propuesta equilibrada
            </button>
            <button type="button" onClick={clearCueSelection}
              disabled={chosenCueIndices.length === 0}
              className="min-h-11 rounded border border-[var(--border)] px-2 py-1 text-xs disabled:opacity-40">
              Limpiar selección SRT
            </button>
          </div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span>
              {filteredCueEntries.length
                ? `Mostrando ${currentCuePage * CUES_PER_PAGE + 1}–${Math.min((currentCuePage + 1) * CUES_PER_PAGE, filteredCueEntries.length)} de ${filteredCueEntries.length} turnos`
                : 'Ningún turno coincide con los filtros'}
              {filteredCueEntries.length !== reviewCues.length ? ` · ${reviewCues.length} en origen` : ''}
            </span>
            <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
              <button type="button" aria-label="Anterior página SRT"
                onClick={() => setCuePage(page => Math.max(0, page - 1))}
                disabled={currentCuePage === 0} className="min-h-11 min-w-11 rounded border border-[var(--border)] px-2 py-1 disabled:opacity-30">
                Anterior
              </button>
              <label className="flex min-h-11 flex-1 flex-wrap items-center justify-center gap-1 sm:flex-none">
                Página
                <input type="number" aria-label="Página de intervenciones SRT"
                  min={1} max={pageCount} value={currentCuePage + 1}
                  onChange={event => {
                    const requested = Number(event.currentTarget.value);
                    if (Number.isSafeInteger(requested) && requested >= 1 && requested <= pageCount) {
                      setCuePage(requested - 1);
                    }
                  }}
                  className="min-h-11 w-14 rounded border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-1 py-1 text-center text-xs text-[var(--theme-control-text)]"/>
                / {pageCount}
              </label>
              <button type="button" aria-label="Siguiente página SRT"
                onClick={() => setCuePage(page => Math.min(pageCount - 1, page + 1))}
                disabled={currentCuePage >= pageCount - 1}
                className="min-h-11 min-w-11 rounded border border-[var(--border)] px-2 py-1 disabled:opacity-30">
                Siguiente
              </button>
            </div>
          </div>
          <div className="min-w-0 space-y-3 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-2 sm:max-h-[32rem] sm:overflow-y-auto sm:p-3">
            {visibleCues.map(({ cue, index }) => {
              const conflicts = overlappingSelectedCues.includes(index)
                ? conflictingSelectedTimedCueIndices(reviewCues, chosenCueIndices, index) : [];
              const trim = conflicts.length === 1
                ? proposeSelectedCueEdgeTrim(reviewCues, chosenCueIndices, index, duration) : null;
              const trimActivity = trim ? cueTrimActivityHint(cue, trim, localVadSnapshot) : 'unavailable';
              const removedEdge = trim ? removedCueEdge(cue, trim) : null;
              const imported = classifyImportedSpeaker(cue.speaker);
              const profile = studioEditorialProfile(imported.speakerRole);
              return (
              <div key={index} role="group" aria-label={`Turno de transcripción ${index + 1}`} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-2 rounded-lg border border-[var(--border)] p-2">
                <label className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-md border border-[var(--border)] focus-within:ring-2 focus-within:ring-[var(--theme-link)]">
                  <input type="checkbox" checked={chosenCueIndices.includes(index)}
                    aria-label={`Seleccionar turno ${index + 1}`}
                    onChange={() => toggleCueSelection(index)}
                    className="h-5 w-5 accent-blue-500"/>
                </label>
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold text-[var(--theme-warning)]">
                    {index + 1} · {formatTime(cue.start)}–{formatTime(cue.end)} ·
                    {profile ? ` ${profile.label} · ${imported.language === 'unknown' ? 'Idioma por revisar' : imported.language.toUpperCase()}` : ' Hablante por revisar'}
                    {hasStudioProfileLanguageMismatch(imported.speakerRole, imported.language) && ' · Revisar idioma del perfil'}
                    {conflicts.length > 0 && (
                      <span className="font-semibold text-[var(--theme-danger)]">
                        {' · Solapa otro turno seleccionado: '}{conflicts.slice(0, 3).map(other => other + 1).join(', ')}
                        {conflicts.length > 3 ? ` y ${conflicts.length - 3} más` : ''}
                      </span>
                    )}
                  </p>
                  <p className="mt-1 break-words text-sm leading-5 text-[var(--text-secondary)]">
                    {cue.text.slice(0, 200)}{cue.text.length > 200 ? '…' : ''}
                  </p>
                <button type="button" onClick={() => previewSubtitleCue(cue, index)}
                  aria-label={previewingId === `subtitle-${index}`
                    ? `Detener escucha de turno ${index + 1}`
                    : `Escuchar solo turno ${index + 1}`}
                  aria-pressed={previewingId === `subtitle-${index}`}
                  className="mt-2 flex min-h-11 w-full items-center justify-center rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--theme-link)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-link)] sm:w-auto">
                  {previewingId === `subtitle-${index}` ? 'Detener' : 'Escuchar turno'}
                </button>
                  {trim && (
                    <div className="mt-3 grid min-w-0 gap-2 rounded-lg border border-[var(--border)] p-2 text-sm text-[var(--text-secondary)] sm:grid-cols-2">
                      <span className="sm:col-span-2">Ajuste propuesto: {trim.start.toFixed(3)}–{trim.end.toFixed(3)} s. No identifica palabras.</span>
                      <span className={trimActivity === 'detected' ? 'sm:col-span-2 font-semibold text-[var(--theme-warning)]' : 'sm:col-span-2'}>
                        {trimActivity === 'detected'
                          ? 'La parte retirada coincide con actividad acústica detectada. Escucha con especial atención.'
                          : trimActivity === 'not-detected'
                            ? 'Sin coincidencia con las regiones detectadas; esto no garantiza silencio.'
                            : 'Sin información acústica suficiente para valorar este ajuste.'}
                      </span>
                      <button type="button" onClick={() => previewSubtitleCue({ ...cue, ...trim }, index, true)}
                        aria-pressed={previewingId === `subtitle-trim-${index}`}
                        className="min-h-11 min-w-0 rounded-lg border border-[var(--border)] px-3 py-2 text-center text-sm text-[var(--theme-link)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-link)]">
                        {previewingId === `subtitle-trim-${index}` ? 'Detener ajuste' : 'Escuchar ajuste'}
                      </button>
                      {removedEdge && (
                        <button type="button" onClick={() => previewSubtitleCue(removedEdge, index, 'removed')}
                          aria-pressed={previewingId === `subtitle-removed-${index}`}
                          aria-label={previewingId === `subtitle-removed-${index}` ? `Detener parte retirada del turno ${index + 1}` : `Escuchar parte que se retiraría del turno ${index + 1}`}
                          className="min-h-11 min-w-0 rounded-lg border border-[var(--border)] px-3 py-2 text-center text-sm text-[var(--theme-link)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-link)]">
                          {previewingId === `subtitle-removed-${index}` ? 'Detener parte retirada' : `Escuchar parte retirada (${Math.round((removedEdge.end - removedEdge.start) * 1000)} ms)`}
                        </button>
                      )}
                      <button type="button" onClick={() => applyCueEdgeTrim(index)}
                        className="min-h-11 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--theme-link)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-link)] sm:col-span-2">
                        Ajustar y conservar ambos turnos
                      </button>
                    </div>
                  )}
                  {conflicts.length > 0 && (
                    <button type="button" onClick={() => keepCueAndRemoveConflicts(index)}
                      className="mt-2 min-h-11 w-full rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--theme-link)] sm:w-auto">
                      Conservar turno {index + 1} y retirar {conflicts.length} {conflicts.length === 1 ? 'conflicto' : 'conflictos'} de la selección
                    </button>
                  )}
                </div>

              </div>
            ); })}
          </div>
          {lastCueTrim && reviewCues[lastCueTrim.index] === lastCueTrim.after && (
            <button type="button" onClick={undoCueEdgeTrim}
              className="min-h-11 rounded border border-[var(--border)] px-3 py-2 text-xs font-semibold text-[var(--theme-link)]">
              Deshacer último ajuste de subtítulos
            </button>
          )}
          <p role="status" aria-label="Estado de selección SRT"
            className="text-xs leading-5 text-[var(--foreground)]">
            {cueSelectionStatus.issue
              ? `Selección no válida: ${cueSelectionStatus.issue}`
              : `Audio seleccionado: ${formatTime(cueSelectionStatus.seconds)}${expandedEditor ? ' (proyecto editorial; exportación limitada a 15:00)' : ' de 15:00 como máximo'}. Verifica los roles antes de aplicar.`}
          </p>
          {(chosenCueIndices.length > 0 || showCueReviewAlertsOnly) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              {chosenCueIndices.length > 0 && <p role="status" aria-label="Resumen de calidad de selección SRT"
                className="text-xs leading-5 text-[var(--theme-warning)]">
                Revisión rápida antes de aplicar: {cueReviewSummary.unknownSpeakers} sin hablante identificado
                {' · '}{cueReviewSummary.originalInterpreters} del intérprete original
                {' · '}{cueReviewSummary.longCues} cortes de más de 1 minuto
                {' · '}{overlappingSelectedCues.length} turnos solapados
                {cueReviewSummary.sourceThirds !== null &&
                  <> · {cueReviewSummary.sourceThirds}/3 partes de la grabación representadas</>}.
                Escucha y confirma cada voz; estos datos se basan solo en etiquetas y tiempos.
              </p>}
              {(selectedCueReviewAlerts > 0 || showCueReviewAlertsOnly) && (
                <button type="button"
                  onClick={() => {
                    const nextAlertsOnly = !showCueReviewAlertsOnly;
                    setShowCueReviewAlertsOnly(nextAlertsOnly);
                    setShowOnlySelectedCues(nextAlertsOnly || chosenCueIndices.length > 0);
                    setCueSearch('');
                    setCuePage(0);
                  }}
                  aria-pressed={showCueReviewAlertsOnly}
                  className="min-h-11 rounded border border-amber-300/30 px-3 py-1.5 text-xs font-semibold text-[var(--theme-warning)] hover:bg-amber-300/10">
                  {showCueReviewAlertsOnly
                    ? chosenCueIndices.length > 0 ? 'Volver a turnos seleccionados' : 'Mostrar todos los turnos'
                    : selectedCueReviewAlerts === 1 ? 'Revisar 1 turno con alerta' : `Revisar ${selectedCueReviewAlerts} turnos con alertas`}
                </button>
              )}
            </div>
          )}
          <button type="button" onClick={applyCueSelection}
            disabled={cueSelectionStatus.issue !== null}
            className="min-h-11 w-full rounded-xl bg-amber-500/20 px-4 py-2 text-sm font-bold sm:w-auto text-[var(--theme-warning)] hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-40">
            Aplicar selección al editor ({chosenCueIndices.length})
          </button>
        </section>
  );
}
