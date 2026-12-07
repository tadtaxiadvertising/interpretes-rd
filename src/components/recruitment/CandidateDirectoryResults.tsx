'use client';

import { useState, type ReactNode } from 'react';
import { Search, Clock } from 'lucide-react';
import { matchesDirectorySearch } from '@/lib/recruitment/candidate-directory';

type DirectoryRow={id:number;searchText:string;content:ReactNode};

export function CandidateDirectoryResults({rows,heading}:{rows:DirectoryRow[];heading:string}) {
  const [query,setQuery]=useState('');
  const visible=rows.filter(row=>matchesDirectorySearch(row.searchText,query));
  return <>
    <div className="p-6 border-b border-[var(--border)] flex flex-wrap gap-4 items-center justify-between">
      <div>
        <h3 className="text-xl font-bold text-[var(--foreground)]">{heading}</h3>
        <p aria-live="polite" className="mt-1 text-xs text-[var(--text-secondary)]">
          {visible.length} de {rows.length} expedientes cargados · hasta 50 por página
        </p>
      </div>
      <div className="relative w-full sm:w-72">
        <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" size={16}/>
        <input type="search" aria-label="Buscar candidatos" placeholder="Buscar en esta página..."
          value={query} maxLength={150} onChange={event=>setQuery(event.target.value)}
          className="w-full rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] py-2 pl-10 pr-4 text-sm text-[var(--foreground)] placeholder:text-[var(--text-secondary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"/>
      </div>
    </div>
    <div role="region" aria-label="Tabla de candidatos" tabIndex={0} className="max-w-full overflow-x-auto">
      <table className="w-full min-w-[850px] text-left">
        <thead className="bg-[var(--theme-surface-muted)]">
          <tr className="text-[var(--text-tertiary)] text-xs uppercase tracking-wider border-b border-[var(--border)]">
            <th scope="col" className="py-6 px-8">Candidato</th>
            <th scope="col" className="py-6 px-4">Contacto</th>
            <th scope="col" className="py-6 px-4">Estado</th>
            <th scope="col" className="py-6 px-4">Simulación</th>
            <th scope="col" className="py-6 px-4 text-right">Acciones</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">{visible.map(row=><tr key={row.id} className="group hover:bg-[var(--theme-hover)] transition-colors">{row.content}</tr>)}</tbody>
      </table>
    </div>
    {visible.length===0&&(
      <div className="p-6 sm:p-16 text-center">
        <Clock aria-hidden="true" size={40} className="mx-auto text-[var(--text-tertiary)] mb-3"/>
        <p className="text-[var(--text-secondary)]">{rows.length?'No hay coincidencias en los expedientes cargados.':'No hay expedientes en esta página.'}</p>
        {query&&<button type="button" onClick={()=>setQuery('')} className="mt-3 rounded-lg px-3 py-2 text-sm font-semibold text-[var(--theme-link)] hover:bg-[var(--theme-hover)] focus-visible:outline-2">Limpiar búsqueda</button>}
      </div>
    )}
  </>;
}
