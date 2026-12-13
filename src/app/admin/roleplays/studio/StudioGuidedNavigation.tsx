'use client';
import type { RefObject, ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import styles from './studio-guided.module.css';

export type StudioGuidedStage = 'source' | 'transcript' | 'edit' | 'finish';
export function stageForStudioAnchor(anchor:string):StudioGuidedStage|null {
  switch(anchor.replace(/^#/,'').trim()){
    case 'studio-source':case 'studio-happyscribe':return 'source';
    case 'studio-subtitles':case 'studio-transcript-review':return 'transcript';
    case 'studio-turns':case 'studio-turns-heading':case 'studio-review-center':case 'studio-editorial-trash':return 'edit';
    case 'studio-export':return 'finish';
    default:return null;
  }
}
type Step={stage:StudioGuidedStage;title:string;detail:string;available:boolean;done:boolean;optional?:boolean};
type Props={steps:Step[];active:StudioGuidedStage;recommended:StudioGuidedStage|null;disabled:boolean;blockedReason?:string;onChange:(stage:StudioGuidedStage)=>void;headingRef?:RefObject<HTMLHeadingElement|null>;compact?:boolean;transport?:ReactNode};
export function StudioGuidedNavigation({steps,active,recommended,disabled,blockedReason,onChange,headingRef,compact=false,transport}:Props){
  const index=steps.findIndex(s=>s.stage===active);
  const current=steps[index];
  if(!current)return null;
  const previous=steps[index-1],next=steps[index+1];
  const required=steps.filter(step=>!step.optional);
  const completed=required.filter(step=>step.done).length;
  return <nav aria-label={compact?'Navegación inferior del flujo guiado':'Etapas del flujo guiado'} className={(compact?styles.dock+" space-y-1.5 p-2":styles.stageMap+" space-y-2 p-3 sm:space-y-3 sm:p-4")+" rounded-xl border border-[var(--border)] bg-[var(--theme-panel)]"}>
    {!compact&&<>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-[var(--theme-link)]">PASO {index+1} DE {steps.length}</p>
        <p className="text-xs text-[var(--text-secondary)]">{completed}/{required.length} etapas esenciales listas</p>
      </div>
      <div role="progressbar" aria-label="Etapa actual" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={index+1} className="h-1.5 overflow-hidden rounded-full bg-[var(--theme-surface-muted)]">
        <div className={styles.progress+' h-full rounded-full bg-[var(--theme-link)]'} style={{width:((index+1)/steps.length*100)+'%'}}/>
      </div>
      <ol aria-label="Mapa de etapas" className={styles.stageList}>
        {steps.map(step=><li key={step.stage} className="min-w-0">
          <button type="button" aria-current={active===step.stage?'step':undefined} disabled={disabled||!step.available} onClick={()=>onChange(step.stage)} className={styles.stepButton+' w-full rounded-lg border p-2 text-left text-xs disabled:opacity-50 '+(active===step.stage?'border-[var(--theme-link)] ring-1 ring-[var(--theme-link)]':'border-[var(--border)]')}>
            <span className="flex items-center gap-1 font-semibold text-[var(--foreground)]">{step.done&&<Check size={14} aria-hidden="true"/>}{step.title}</span>
            <span className={styles.stepDetail+" mt-1 block text-[var(--text-secondary)]"}>{step.detail}</span>
            {(step.optional||recommended===step.stage&&active!==step.stage)&&<span className="mt-1 flex flex-wrap gap-x-2">
              {step.optional&&<span className="text-[var(--text-secondary)]">Opcional</span>}
              {recommended===step.stage&&active!==step.stage&&<span className="font-semibold text-[var(--theme-link)]">Recomendado</span>}
            </span>}
          </button>
        </li>)}
      </ol>
      <div key={active} className={styles.enter}>
        <h2 ref={headingRef} tabIndex={-1} className="scroll-mt-4 text-lg font-semibold text-[var(--foreground)]">{current.title}</h2>
        <p className="text-xs text-[var(--text-secondary)]">{current.detail}</p>
      </div>
    </>}
    {compact&&<p className="text-xs font-semibold text-[var(--text-secondary)]">Paso {index+1}/{steps.length} · {current.title.replace(/^\d+\.\s*/,'')}</p>}
    {disabled&&blockedReason&&<p role={compact?undefined:'status'} className="text-xs font-medium text-[var(--theme-warning)]">{blockedReason}</p>}
    {compact&&transport}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" disabled={disabled||!previous?.available} onClick={()=>previous&&onChange(previous.stage)} className="theme-action-secondary inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-40"><ArrowLeft size={16} aria-hidden="true"/>Anterior</button>
      {next&&<button type="button" disabled={disabled||!next.available} onClick={()=>onChange(next.stage)} className="theme-action-primary inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-40">Siguiente: {next.title.replace(/^\d+\.\s*/,'')}<ArrowRight size={16} aria-hidden="true"/></button>}
    </div>
  </nav>;
}
