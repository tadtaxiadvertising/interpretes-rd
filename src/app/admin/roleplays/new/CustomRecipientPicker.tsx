'use client';

import { useEffect, useRef, useState } from 'react';
import { MAX_CUSTOM_ROLEPLAY_RECIPIENTS, parseCustomRoleplayRecipientIds, type CustomRoleplayRecipientType } from '@/lib/roleplay/custom-recipient-selection';

type Recipient = {id:number;name:string;email?:string|null;emailCorporativo?:string|null;externalId?:string|null};
type Status = 'eligible'|'blocked'|'unavailable';
export type VerifiedCustomGroup = { type:CustomRoleplayRecipientType; ids:number[]; eligibleCount:number };
type Props = {type:CustomRoleplayRecipientType;participants:Recipient[];publicationEnabled?:boolean;onVerified?:(group:VerifiedCustomGroup|null)=>void};
const PAGE_SIZE = 25;
const normalize = (value:string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es').trim();
const labels:Record<Status,string> = {eligible:'Elegible',blocked:'Sesión anterior bloqueante',unavailable:'No disponible'};

export default function CustomRecipientPicker({type,participants,publicationEnabled=false,onVerified}:Props) {
  const [search,setSearch]=useState('');
  const [page,setPage]=useState(0);
  const [selected,setSelected]=useState<number[]>([]);
  const [result,setResult]=useState<Map<number,Status>|null>(null);
  const [checking,setChecking]=useState(false);
  const [error,setError]=useState('');
  const request=useRef<AbortController|null>(null);
  const revision=useRef(0);
  useEffect(()=>()=>{revision.current++;request.current?.abort();},[]);
  const query=normalize(search);
  const matches=participants.filter(item=>!query||String(item.id)===query||
    [item.name,item.email,item.emailCorporativo,item.externalId].some(value=>normalize(value??'').includes(query)));
  const pages=Math.max(1,Math.ceil(matches.length/PAGE_SIZE));
  const visiblePage=Math.min(page,pages-1);
  const visible=matches.slice(visiblePage*PAGE_SIZE,(visiblePage+1)*PAGE_SIZE);
  const chosen=new Set(selected);
  const update=(next:number[])=>{
    revision.current++;
    request.current?.abort();
    request.current=null;
    setChecking(false);
    setResult(null);
    setError('');
    setSelected(next);
    onVerified?.(null);
  };
  const toggle=(id:number)=> {
    if(chosen.has(id)) update(selected.filter(item=>item!==id));
    else if(selected.length<MAX_CUSTOM_ROLEPLAY_RECIPIENTS) update([...selected,id]);
  };
  const check=async()=>{
    if(request.current) return;
    const ids=parseCustomRoleplayRecipientIds(selected.map(String));
    if(!ids) return;
    const epoch=++revision.current;
    const controller=new AbortController();
    request.current=controller;
    setChecking(true);setError('');setResult(null);onVerified?.(null);
    const params=new URLSearchParams({participantType:type});
    ids.forEach(id=>params.append('participantId',String(id)));
    try{
      const response=await fetch('/api/admin/roleplays/eligibility?'+params.toString(),{cache:'no-store',credentials:'same-origin',signal:controller.signal});
      const body=await response.json();
      if(epoch!==revision.current||controller.signal.aborted) return;
      const rows:unknown=body?.data?.recipients;
      if(!response.ok||body?.success!==true||!Array.isArray(rows)||rows.length!==ids.length) throw new Error('invalid preview');
      const statuses=new Map<number,Status>();
      for(const row of rows){
        if(!row||!ids.includes(row.id)||statuses.has(row.id)||!['eligible','blocked','unavailable'].includes(row.status)) throw new Error('invalid recipient');
        statuses.set(row.id,row.status);
      }
      setResult(statuses);
      onVerified?.({type,ids,eligibleCount:[...statuses.values()].filter(status=>status==='eligible').length});
    }catch{
      if(epoch===revision.current&&!controller.signal.aborted) setError('No se pudo verificar el grupo. Inténtalo nuevamente.');
    }finally{
      if(epoch===revision.current){request.current=null;setChecking(false);}
    }
  };
  return <section aria-label="Selección de grupo personalizado" className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] p-3 sm:p-4">
    <h4 className="font-semibold text-[var(--foreground)]">Grupo personalizado · vista previa</h4>
    <p className="text-xs text-[var(--text-secondary)]">Selecciona hasta {MAX_CUSTOM_ROLEPLAY_RECIPIENTS} destinatarios. Esta consulta no crea sesiones. {publicationEnabled ? 'La creación requiere confirmación posterior y el servidor volverá a verificar a todos los seleccionados.' : 'La publicación personalizada aún no está habilitada.'}</p>
    <label className="block text-sm font-medium text-[var(--foreground)]">Buscar en el grupo
      <input type="search" value={search} onChange={event=>{setSearch(event.currentTarget.value);setPage(0);}} placeholder="Nombre, correo o ID" className="mt-1 min-h-11 w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 text-[var(--theme-control-text)]"/>
    </label>
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
      <span>{matches.length} coincidencias · {selected.length} de {MAX_CUSTOM_ROLEPLAY_RECIPIENTS} seleccionados</span>
      {search&&<button type="button" onClick={()=>{setSearch('');setPage(0);}} className="theme-action-secondary min-h-11 rounded-lg px-3">Limpiar filtro del grupo</button>}
    </div>
    <ul className="space-y-1">
      {visible.map(item=><li key={item.id} className="rounded-lg border border-[var(--border)] p-2">
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" aria-label={item.name+' ID '+item.id} checked={chosen.has(item.id)} disabled={!chosen.has(item.id)&&selected.length>=MAX_CUSTOM_ROLEPLAY_RECIPIENTS} onChange={()=>toggle(item.id)}/>
          <span className="min-w-0 break-words text-[var(--foreground)]">{item.name}<span className="block text-xs text-[var(--text-secondary)]">ID {item.id}{item.email?' · '+item.email:''}</span></span>
        </label>
      </li>)}
    </ul>
    {!matches.length&&<p className="text-sm text-[var(--text-secondary)]">No hay coincidencias.</p>}
    {pages>1&&<nav aria-label="Paginación del grupo" className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <button type="button" disabled={visiblePage===0} onClick={()=>setPage(visiblePage-1)} className="theme-action-secondary min-h-11 rounded-lg px-3 disabled:opacity-50">Anterior</button>
      <span>Página {visiblePage+1} de {pages}</span>
      <button type="button" disabled={visiblePage===pages-1} onClick={()=>setPage(visiblePage+1)} className="theme-action-secondary min-h-11 rounded-lg px-3 disabled:opacity-50">Siguiente</button>
    </nav>}
    {selected.length>0&&<section aria-label="Destinatarios del grupo" className="space-y-2 rounded-lg border border-[var(--border)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><h5 className="text-sm font-semibold text-[var(--foreground)]">Selección actual ({selected.length})</h5><button type="button" onClick={()=>update([])} className="theme-action-secondary min-h-11 rounded-lg px-3 text-xs">Vaciar grupo</button></div>
      <ul className="max-h-64 space-y-1 overflow-y-auto">{selected.map(id=>{
        const item=participants.find(p=>p.id===id);const status=result?.get(id);
        return <li key={id} className="flex flex-wrap items-center justify-between gap-2 text-sm"><span className="min-w-0 break-words">{item?.name??'ID '+id}{status&&<span className="block text-xs text-[var(--text-secondary)]">{labels[status]}</span>}</span><button type="button" aria-label={'Quitar '+(item?.name??'ID '+id)} onClick={()=>toggle(id)} className="theme-action-secondary min-h-11 rounded-lg px-3 text-xs">Quitar</button></li>;
      })}</ul>
    </section>}
    <button type="button" disabled={!selected.length||checking} onClick={()=>void check()} className="theme-action-primary min-h-11 w-full rounded-lg px-4 py-2 font-semibold disabled:opacity-50 sm:w-auto">{checking?'Verificando grupo…':'Comprobar elegibilidad del grupo'}</button>
    {error&&<p role="alert" className="text-sm text-[var(--theme-warning)]">{error}</p>}
    {result&&<p role="status" aria-label="Resultado de elegibilidad del grupo" className="text-sm text-[var(--foreground)]">{[...result.values()].filter(value=>value==='eligible').length} elegibles de {selected.length} seleccionados. La elegibilidad es orientativa y puede cambiar.</p>}
  </section>;
}
