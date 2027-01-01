'use client';

import type { Ref } from 'react';

type WorkspaceStage = 'edit' | 'finish';
type Props = {
  stage: WorkspaceStage;
  onStageChange: (stage: WorkspaceStage) => void;
  onExit: () => void;
  exitRef: Ref<HTMLButtonElement>;
  navigationDisabled?: boolean;
};

/** Stage switching changes presentation only; editorial and media state live in the page. */
export default function StudioWorkspaceHeader({ stage, onStageChange, onExit, exitRef, navigationDisabled = false }: Props) {
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
      <h1 className="text-base font-bold text-[var(--foreground)]">Audio Studio</h1>
      <div className="grid w-full min-w-0 grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap" role="group" aria-label="Etapas del escritorio">
        <button type="button" disabled={navigationDisabled} aria-pressed={stage === 'edit'} onClick={() => onStageChange('edit')}
          className={`min-h-11 min-w-11 rounded-lg px-3 py-2 text-xs font-semibold sm:min-h-0 sm:min-w-0 ${stage === 'edit' ? 'theme-action-primary' : 'theme-action-secondary'}`}>Editar proyecto</button>
        <button type="button" disabled={navigationDisabled} aria-pressed={stage === 'finish'} onClick={() => onStageChange('finish')}
          className={`min-h-11 min-w-11 rounded-lg px-3 py-2 text-xs font-semibold sm:min-h-0 sm:min-w-0 ${stage === 'finish' ? 'theme-action-primary' : 'theme-action-secondary'}`}>Finalizar y exportar</button>
        <button ref={exitRef} type="button" disabled={navigationDisabled} onClick={onExit}
          className="theme-action-secondary col-span-2 min-h-11 min-w-11 rounded-lg px-3 py-2 text-xs font-semibold sm:min-h-0 sm:min-w-0">Salir del escritorio</button>
      </div>
    </div>
  );
}
