import React from 'react';
import { 
  Users, 
  Mail,
  Phone,
  Globe,
  Calendar,
  CheckCircle2,
  XCircle
} from 'lucide-react';
import prisma from '@/lib/prisma';
import { validateAction } from '@/lib/auth/actions';
import { cn } from '@/lib/utils';
import {
  candidateStatusDisplay,
  isHired,
  isInInterview,
  isRejected,
  statusToneClass,
} from '@/lib/recruitment/status-display';

import { AddCandidateButton } from '@/components/AddCandidateButton';
import { ExportCandidatesButton } from '@/components/ExportCandidatesButton';
import { CandidateActions } from '@/components/CandidateActions';
import { CandidateDirectoryResults } from '@/components/recruitment/CandidateDirectoryResults';
import Link from 'next/link';
import { CandidateGlobalSearch } from '@/components/recruitment/CandidateGlobalSearch';
import { parseFocusedCandidate } from '@/lib/recruitment/candidate-global-search';
import { DIRECTORY_VIEWS, DIRECTORY_PAGE_SIZE, DIRECTORY_MAX_PAGE, candidateDirectoryWhere, parseDirectoryView, parseDirectoryPage, directoryPageHref, type DirectoryView } from '@/lib/recruitment/candidate-directory';

interface Candidate {
  id: number;
  name: string;
  email: string;
  telefono: string | null;
  pais: string | null;
  englishLevel: string | null;
  speedtestMbps: number | null;
  notas: string | null;
  resultRoleplay: number | null;
  applicationStatus: string | null;
}

interface Stat {
  label: string;
  count: number | string;
  icon: React.ElementType;
  color: string;
}

export const dynamic = 'force-dynamic';

async function getCandidates(view:DirectoryView,page:number,focusedId:number|null): Promise<{rows:Candidate[];hasNext:boolean} | null> {
  try {
    // A focused identifier is a new direct lookup surface; verify the
    // administrator independently of the parent layout before reading it.
    if(focusedId!==null){
      const auth=await validateAction('admin');
      if('error' in auth||auth.user.role!=='admin'||!auth.user.profileId)return null;
      const profile=await prisma.userProfile.findUnique({where:{id:auth.user.profileId},select:{id:true,role:true}});
      if(!profile||profile.id!==auth.user.profileId||profile.role!=='admin')return null;
    }
    const candidates = await prisma.recruitmentCandidate.findMany({
      where: focusedId===null?candidateDirectoryWhere(view):{id:focusedId},
      orderBy: [{ createdAt: 'desc' },{ id:'desc' }],
      skip:focusedId===null?(page-1)*DIRECTORY_PAGE_SIZE:0,
      take:focusedId===null?DIRECTORY_PAGE_SIZE+1:1,
      include: {
        applications: { select: { status: true }, take: 1, orderBy: { createdAt: 'desc' as const } },
      },
    });
    return {hasNext:candidates.length>DIRECTORY_PAGE_SIZE,rows:candidates.slice(0,DIRECTORY_PAGE_SIZE).map((candidate) => {
      const { applications, ...rest } = candidate;
      return {
        ...(rest as Omit<Candidate, 'applicationStatus'>),
        applicationStatus: applications[0]?.status ?? null,
      };
    })};
  } catch (error) {
    console.error('Error fetching candidates from DB:', error instanceof Error ? 'Error' : 'UnknownError');
    return null;
  }
}

export default async function RecruitmentPage({searchParams}: {searchParams:Promise<{view?:string|string[];page?:string|string[];candidate?:string|string[]}>}) {
  const params=await searchParams;
  const focusedId=parseFocusedCandidate(params.candidate);
  const invalidFocus=params.candidate!==undefined&&focusedId===null;
  const focused=focusedId!==null;
  const view=focused?'all':parseDirectoryView(params.view);
  const page=focused?1:parseDirectoryPage(params.page);
  const result=invalidFocus?null:await getCandidates(view,page,focusedId);
  const candidates=result?.rows??[];
  const heading=focused?'Expediente localizado':DIRECTORY_VIEWS.find(item=>item.key===view)!.heading;

  const inInterviewCount = candidates.filter((c) => isInInterview(c.applicationStatus)).length;
  const hiredCount = candidates.filter((c) => isHired(c.applicationStatus)).length;
  const rejectedCount = candidates.filter((c) => isRejected(c.applicationStatus)).length;

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-700">
      <header className="flex flex-wrap justify-between items-center gap-4">
        <div>
          <h2 className="text-2xl sm:text-3xl font-bold text-[var(--foreground)]">Gestión de postulaciones</h2>
          <p className="text-[var(--text-secondary)]">Consulta y administra las postulaciones y sus etapas de selección.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link href="/recruitment/metrics" className="theme-action-secondary inline-flex min-h-11 items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold">Métricas de selección</Link>
          {result!==null&&<div className="space-y-1"><ExportCandidatesButton data={candidates as any}/><p className="text-xs text-[var(--text-secondary)]">CSV de la página cargada</p></div>}
          <AddCandidateButton />
        </div>
      </header>


      {/* Counts refer only to the loaded view, not global/monthly totals. */}
      {result!==null&&<div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        {[
          { label: 'Expedientes cargados', count: candidates.length, icon: Users, color: 'text-[var(--theme-link)]' },
          { label: 'En entrevista', count: inInterviewCount, icon: Calendar, color: 'text-[var(--theme-purple)]' },
          { label: 'Contratados en la página', count: hiredCount, icon: CheckCircle2, color: 'text-[var(--theme-success)]' },
          { label: 'Cerrados sin contratación', count: rejectedCount, icon: XCircle, color: 'text-[var(--theme-danger)]' },
        ].map((stat: Stat, i: number) => (
          <div key={i} className="glass p-6 rounded-3xl border border-[var(--border)]">
            <div className="flex justify-between items-start">
              <div className={`p-3 rounded-2xl bg-[var(--theme-surface-muted)] ${stat.color}`}>
                <stat.icon size={20} />
              </div>
            </div>
            <div className="mt-4">
              <p className="text-sm text-[var(--text-tertiary)] font-medium">{stat.label}</p>
              <h3 className="text-2xl font-bold text-[var(--foreground)] mt-1">{stat.count}</h3>
            </div>
          </div>
        ))}
      </div>}

      <CandidateGlobalSearch/>
      {/* Candidates List */}
      <div className="glass rounded-3xl overflow-visible">
        <nav aria-label="Vistas del directorio" className="flex flex-wrap gap-2 border-b border-[var(--border)] p-4 sm:px-6">
          {DIRECTORY_VIEWS.map(item=>(
            <Link key={item.key} href={directoryPageHref(item.key,1)}
              aria-current={!focused&&view===item.key?'page':undefined}
              className={cn('rounded-xl px-4 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2',
                view===item.key?'bg-[var(--theme-hover)] text-[var(--foreground)] border border-[var(--border)]':'text-[var(--text-secondary)] hover:bg-[var(--theme-hover)]')}>
              {item.label}
            </Link>
          ))}
        </nav>
        {focused&&<div className="border-b border-[var(--border)] px-6 py-3"><Link href="/recruitment" className="text-sm font-semibold text-[var(--theme-link)] focus-visible:outline-2">Volver al directorio</Link></div>}
        {invalidFocus?<p role="alert" className="p-6 text-sm text-[var(--theme-danger)]">Identificador de expediente inválido.</p>:result===null?<p role="alert" className="p-6 text-sm text-[var(--theme-danger)]">No se pudo cargar el directorio. Actualiza la página para reintentar.</p>:
          <><CandidateDirectoryResults key={focused?'candidate:'+focusedId:view+':'+page} heading={heading} rows={candidates.map(candidate=>{
            const display=candidateStatusDisplay(candidate.applicationStatus);
            return {id:candidate.id,searchText:[candidate.name,candidate.email,candidate.telefono,candidate.pais,display.label].filter(Boolean).join(' '),content:<>
                <td className="py-6 px-8">
                  <div className="flex items-center gap-4">
                    <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500/10 to-purple-500/10 flex items-center justify-center text-[var(--theme-link)] font-bold border border-[var(--border)]">
                      {candidate.name.charAt(0)}
                    </div>
                    <div>
                      <p className="font-bold text-[var(--foreground)] group-hover:text-[var(--theme-link)] transition-colors">
                        {candidate.name}
                      </p>
                      <p className="text-xs text-[var(--text-tertiary)] flex items-center gap-1 mt-1">
                        <Globe size={12} /> {candidate.pais || 'Remoto'}
                      </p>
                    </div>
                  </div>
                </td>
                <td className="py-6 px-4">
                  <div className="space-y-1">
                    <p className="text-sm text-[var(--text-secondary)] flex items-center gap-2">
                      <Mail size={14} className="text-[var(--text-tertiary)]" /> {candidate.email}
                    </p>
                    {candidate.telefono && (
                      <p className="text-xs text-[var(--text-tertiary)] flex items-center gap-2">
                        <Phone size={14} className="text-[var(--text-tertiary)]" /> {candidate.telefono}
                      </p>
                    )}
                  </div>
                </td>
                <td className="py-6 px-4">
                  <span className={cn(
                    "px-3 py-1 rounded-full text-xs font-bold",
                    statusToneClass(display.tone)
                  )}>
                    {display.label}
                  </span>
                </td>
                <td className="py-6 px-4">
                  {candidate.resultRoleplay !== null && candidate.resultRoleplay !== undefined ? (
                    <div className="flex items-center gap-2">
                      <div className="w-12 bg-[var(--theme-track)] h-1.5 rounded-full overflow-hidden">
                        <div 
                          className={cn(
                            "h-full rounded-full",
                            candidate.resultRoleplay >= 80 ? "bg-[var(--theme-success)]" :
                            candidate.resultRoleplay >= 70 ? "bg-[var(--theme-warning)]" : "bg-[var(--theme-danger)]"
                          )}
                          style={{ width: `${candidate.resultRoleplay}%` }}
                        />
                      </div>
                      <span className="text-sm font-bold text-[var(--foreground)]">{candidate.resultRoleplay}%</span>
                    </div>
                  ) : (
                    <span className="text-xs text-[var(--text-tertiary)]">Pendiente de evaluación</span>
                  )}
                </td>
                <td className="py-6 px-4 text-right">
                  <CandidateActions candidate={candidate} />
                </td>
            </>};
          })}/>
          {!focused&&<nav aria-label="Paginación de candidatos" className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] p-4 sm:px-6">
            <p className="text-sm text-[var(--text-secondary)]">Página {page} · {candidates.length} expedientes</p>
            <div className="flex flex-wrap items-center gap-2">
              {page>1&&<Link href={directoryPageHref(view,1)} className="theme-action-secondary rounded-xl px-3 py-2 text-sm">Primera</Link>}
              {page>1?<Link href={directoryPageHref(view,page-1)} className="theme-action-secondary rounded-xl px-3 py-2 text-sm">Anterior</Link>:<span aria-disabled="true" className="px-3 py-2 text-sm text-[var(--text-tertiary)]">Anterior</span>}
              {result.hasNext&&page<DIRECTORY_MAX_PAGE?<Link href={directoryPageHref(view,page+1)} className="theme-action-primary rounded-xl px-3 py-2 text-sm">Siguiente</Link>:<span aria-disabled="true" className="px-3 py-2 text-sm text-[var(--text-tertiary)]">Siguiente</span>}
            </div>
            {result.hasNext&&page===DIRECTORY_MAX_PAGE&&<p className="w-full text-xs text-[var(--text-secondary)]">Límite de navegación alcanzado. Selecciona una vista más específica.</p>}
          </nav>}</>}
      </div>
    </div>
  );
}
