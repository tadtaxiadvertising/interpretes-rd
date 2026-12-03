'use client';

import { ArrowLeft, ArrowRight } from 'lucide-react';

export type StudioFinalStep = 'quality' | 'prepare' | 'assign';

type Props = {
  active: StudioFinalStep;
  hasPackage: boolean;
  disabled: boolean;
  issues: number;
  pending: number;
  hasPendingTranscript: boolean;
  onChange: (step: StudioFinalStep) => void;
};

export function StudioFinalizationSteps({active,hasPackage,disabled,issues,pending,hasPendingTranscript,onChange}:Props){
  const steps = [
    {id:'quality',title:'1. Calidad',detail:issues || pending || hasPendingTranscript ? 'Revisión pendiente' : 'Revisión editorial completa'},
    {id:'prepare',title:'2. Preparación',detail:hasPackage?'Paquete listo':'Elige cómo preparar'},
    {id:'assign',title:'3. Asignación',detail:hasPackage?'Elige destinatarios':'Requiere un paquete'},
  ] as const;
  const index=steps.findIndex(step=>step.id===active);
  return <nav aria-label="Etapas de finalización" className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] p-3">
    <ol className="grid grid-cols-3 gap-2">
      {steps.map(step=><li key={step.id} className="min-w-0">
        <button type="button" aria-current={active===step.id?'step':undefined} disabled={disabled||(step.id==='assign'&&!hasPackage)} onClick={()=>onChange(step.id)}
          className={'min-h-14 w-full rounded-lg border p-2 text-left text-xs disabled:opacity-50 '+(active===step.id?'border-[var(--theme-link)] ring-1 ring-[var(--theme-link)]':'border-[var(--border)]')}>
          <span className="block font-semibold text-[var(--foreground)]">{step.title}</span>
          <span className="mt-1 block break-words text-[var(--text-secondary)]">{step.detail}</span>
        </button>
      </li>)}
    </ol>
    {(issues>0||pending>0||hasPendingTranscript)&&<p className="text-xs text-[var(--theme-warning)]">Revisión editorial: {issues} con incidencias · {pending} por confirmar{hasPendingTranscript?' · transcripción pendiente':''}. La preparación mantiene sus propias validaciones; revisar esta pantalla no confirma los turnos.</p>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      {index>0?<button type="button" disabled={disabled} onClick={()=>onChange(steps[index-1].id)} className="theme-action-secondary inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50"><ArrowLeft size={16} aria-hidden="true"/>Anterior paso de finalización</button>:<span/>}
      {index<2&&<button type="button" disabled={disabled||(index===1&&!hasPackage)} onClick={()=>onChange(steps[index+1].id)} className="theme-action-primary inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">{index===0?'Siguiente: Preparación':'Siguiente: Asignación'}<ArrowRight size={16} aria-hidden="true"/></button>}
    </div>
    {active==='prepare'&&!hasPackage&&<p className="text-xs text-[var(--text-secondary)]">Prepara un paquete compatible para habilitar la asignación. Descargar un plan JSON no crea un paquete en esta pestaña.</p>}
  </nav>;
}
