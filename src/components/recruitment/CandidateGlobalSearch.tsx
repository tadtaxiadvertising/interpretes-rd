'use client';

import { useRef,useState,type FormEvent } from 'react';
import Link from 'next/link';
import { Search,Loader2 } from 'lucide-react';
import { searchCandidateDirectory } from '@/app/actions/recruitment-directory-search';
import { candidateStatusDisplay,statusToneClass } from '@/lib/recruitment/status-display';
import { parseCandidateSearch,focusedCandidateHref,GLOBAL_SEARCH_MAX_PAGE,type CandidateSearchResult } from '@/lib/recruitment/candidate-global-search';

const errors={forbidden:'No tienes autorización para esta búsqueda.',invalid:'Introduce entre 3 y 150 caracteres, con hasta cinco términos de al menos dos caracteres.',unavailable:'No se pudo completar la búsqueda. Inténtalo nuevamente.'};
export function CandidateGlobalSearch(){
  const [query,setQuery]=useState('');
  const [result,setResult]=useState<CandidateSearchResult|null>(null);
  const [pending,setPending]=useState(false);
  const inFlight=useRef(false);
  async function search(page:number){
    if(inFlight.current)return;
    if(!parseCandidateSearch({query,page})){setResult({ok:false,reason:'invalid'});return;}
    inFlight.current=true;setPending(true);setResult(null);
    try{setResult(await searchCandidateDirectory({query,page}));}
    catch{setResult({ok:false,reason:'unavailable'});}
    finally{inFlight.current=false;setPending(false);}
  }
  function submit(event:FormEvent<HTMLFormElement>){event.preventDefault();void search(1);}
  return <section aria-label="Búsqueda global de candidatos" className="glass rounded-3xl p-4 sm:p-6 space-y-4">
    <div><h3 className="text-lg font-bold text-[var(--foreground)]">Buscar en todo el directorio</h3>
      <p className="text-sm text-[var(--text-secondary)]">Localiza expedientes de cualquier estado por nombre, correo, teléfono o provincia.</p></div>
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <input type="search" aria-label="Buscar en todo el directorio" value={query} maxLength={150} disabled={pending}
        onChange={event=>{setQuery(event.target.value);setResult(null);}} placeholder="Nombre, correo o teléfono"
        className="min-w-0 flex-1 rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 py-2.5 text-[var(--foreground)] focus-visible:outline-2"/>
      <button type="submit" disabled={pending||query.trim().length<3} className="theme-action-primary flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm">
        {pending?<Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true"/>:<Search size={16} aria-hidden="true"/>}Buscar
      </button>
      {(query||result)&&<button type="button" disabled={pending} onClick={()=>{setQuery('');setResult(null);}} className="theme-action-secondary rounded-xl px-3 py-2.5 text-sm">Limpiar</button>}
    </form>
    {pending&&<p role="status" className="text-sm text-[var(--text-secondary)]">Buscando expedientes…</p>}
    {result&&!result.ok&&<p role="alert" className="text-sm text-[var(--theme-danger)]">{errors[result.reason]}</p>}
    {result?.ok&&<div className="space-y-3">
      <p aria-live="polite" className="text-sm text-[var(--text-secondary)]">{result.rows.length?result.rows.length+' coincidencias en esta página':'No se encontraron coincidencias en esta página.'}</p>
      <ul className="divide-y divide-[var(--border)]">
        {result.rows.map(row=>{
          const status=candidateStatusDisplay(row.applicationStatus);
          return <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1"><p className="break-words font-semibold text-[var(--foreground)]">{row.name}</p>
              <p className="break-all text-xs text-[var(--text-secondary)]">{row.email}</p>
              <p className="text-xs text-[var(--text-secondary)]">{[row.telefono,row.pais].filter(Boolean).join(' · ')}</p></div>
            <span className={'rounded-full px-2 py-1 text-xs font-semibold '+statusToneClass(status.tone)}>{status.label}</span>
            <Link href={focusedCandidateHref(row.id)} prefetch={false} className="theme-action-secondary rounded-lg px-3 py-2 text-sm" aria-label={'Abrir expediente de '+row.name}>Abrir expediente</Link>
          </li>;
        })}
      </ul>
      <nav aria-label="Paginación de búsqueda global" className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-[var(--text-secondary)]">Página {result.page} · hasta 20 resultados</span>
        <div className="flex gap-2">
          <button type="button" disabled={result.page<=1} onClick={()=>void search(result.page-1)} className="theme-action-secondary rounded-lg px-3 py-2 text-sm">Anterior</button>
          <button type="button" disabled={!result.hasNext||result.page>=GLOBAL_SEARCH_MAX_PAGE} onClick={()=>void search(result.page+1)} className="theme-action-secondary rounded-lg px-3 py-2 text-sm">Siguiente</button>
        </div>
        {result.hasNext&&result.page===GLOBAL_SEARCH_MAX_PAGE&&<p className="w-full text-xs text-[var(--text-secondary)]">Refina los términos para encontrar más coincidencias.</p>}
      </nav>
    </div>}
  </section>;
}
