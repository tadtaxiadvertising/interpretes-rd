'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

type Scenario = { title: string; available: boolean; reviewCount?: number };

/** Coordinate native controls within this review only. Never autoplay or
 * rewind another scenario, and leave unrelated media outside the group alone. */
export default function LibraryPlaybackGroup({ children, scenarios = [] }: { children: ReactNode; scenarios?: readonly Scenario[] }) {
  const group = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState(0);
  const [finished, setFinished] = useState<ReadonlySet<number>>(() => new Set());
  useEffect(() => {
    const section = group.current;
    if (!section) return;
    return () => {
      for (const audio of section.querySelectorAll('audio')) {
        if (!audio.paused) audio.pause();
      }
    };
  }, []);
  const availableCount = scenarios.filter(scenario => scenario.available).length;
  const finishedCount = scenarios.filter((scenario, index) => scenario.available && finished.has(index)).length;
  const reviewIndices = scenarios.flatMap((scenario, index) => (scenario.reviewCount ?? 0) > 0 ? [index] : []);
  const jump = (index: number) => {
    const article = group.current?.querySelector<HTMLElement>('#library-scenario-' + (index + 1));
    if (!article) return;
    article.focus({ preventScroll: true });
    article.scrollIntoView({ block: 'start', behavior: 'instant' });
  };
  return (
    <section ref={group} aria-label="Escenarios de la plantilla" className="space-y-4"
      onPlayCapture={event => {
        const current = event.target;
        if (!(current instanceof HTMLAudioElement)) return;
        for (const audio of event.currentTarget.querySelectorAll('audio')) {
          if (audio !== current && !audio.paused) audio.pause();
        }
      }}
      onEndedCapture={event => {
        const audio = event.target;
        if (!(audio instanceof HTMLAudioElement)) return;
        const value = audio.dataset.scenarioIndex;
        if (value === undefined || !/^[0-9]+$/.test(value)) return;
        const index = Number(value);
        if (!scenarios[index]?.available) return;
        setFinished(previous => previous.has(index) ? previous : new Set([...previous, index]));
      }}>
      {scenarios.length > 0 && (
        <nav aria-label="Navegación de escenarios" className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] p-4">
          <p role="status" className="text-sm font-semibold text-[var(--foreground)]">{finishedCount} de {availableCount} audios disponibles llegaron al final{availableCount < scenarios.length ? ` · ${scenarios.length - availableCount} sin audio disponible` : ''}.</p>
          {availableCount > 0 && <progress aria-label="Audios que llegaron al final" value={finishedCount} max={availableCount} className="h-2 w-full" />}
          <p className="text-xs text-[var(--text-secondary)]">Indicador temporal de reproducción, no certifica una revisión completa. Se reinicia al salir.</p>
          {reviewIndices.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--theme-control-border)] p-3">
              <p className="text-sm text-[var(--text-secondary)]">{reviewIndices.length} de {scenarios.length} escenarios con avisos editoriales. Son orientativos, no bloquean la asignación.</p>
              <button type="button" onClick={() => { setSelected(reviewIndices[0]); jump(reviewIndices[0]); }} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Ver primer aviso</button>
            </div>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor="library-scenario-select" className="mb-1 block text-sm font-semibold text-[var(--foreground)]">Ir a escenario</label>
              <select id="library-scenario-select" value={selected} onChange={event => setSelected(Number(event.target.value))}
                className="min-h-11 w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 py-2 text-base text-[var(--theme-control-text)]">
                {scenarios.map((scenario, index) => <option key={index} value={index}>{index + 1}. {scenario.title}{!scenario.available ? ' — Sin audio' : finished.has(index) ? ' — Llegó al final' : ''}{(scenario.reviewCount ?? 0) > 0 ? ' — Revisar metadatos' : ''}</option>)}
              </select>
            </div>
            <button type="button" onClick={() => jump(selected)} className="theme-action-secondary min-h-11 rounded-lg px-4 py-2 text-sm font-semibold">Ir</button>
          </div>
        </nav>
      )}
      <p className="text-sm text-[var(--text-secondary)]">Al reproducir otro escenario se pausa el anterior. Puedes continuar desde donde lo dejaste.</p>
      {children}
    </section>
  );
}
