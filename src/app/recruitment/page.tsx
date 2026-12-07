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
import { DIRECTORY_VIEWS, candidateDirectoryWhere, parseDirectoryView, type DirectoryView } from '@/lib/recruitment/candidate-directory';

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

async function getCandidates(view:DirectoryView): Promise<Candidate[] | null> {
  try {
    const candidates = await prisma.recruitmentCandidate.findMany({
      where: candidateDirectoryWhere(view),
      orderBy: [{ createdAt: 'desc' },{ id:'desc' }],
      take: 50,
      include: {
        applications: { select: { status: true }, take: 1, orderBy: { createdAt: 'desc' as const } },
      },
    });
    return candidates.map((candidate) => {
      const { applications, ...rest } = candidate;
      return {
        ...(rest as Omit<Candidate, 'applicationStatus'>),
        applicationStatus: applications[0]?.status ?? null,
      };
    });
  } catch (error) {
    console.error('Error fetching candidates from DB:', error instanceof Error ? 'Error' : 'UnknownError');
    return null;
  }
}

export default async function RecruitmentPage({searchParams}: {searchParams?:Promise<{view?:string|string[]}>} = {}) {
  const view=parseDirectoryView((await searchParams)?.view);
  const result=await getCandidates(view);
  const candidates=result??[];
  const heading=DIRECTORY_VIEWS.find(item=>item.key===view)!.heading;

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
          {result!==null&&<ExportCandidatesButton data={candidates as any} />}
          <AddCandidateButton />
        </div>
      </header>


      {/* Counts refer only to the loaded view, not global/monthly totals. */}
      {result!==null&&<div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        {[
          { label: 'Expedientes cargados', count: candidates.length, icon: Users, color: 'text-[var(--theme-link)]' },
          { label: 'En entrevista', count: inInterviewCount, icon: Calendar, color: 'text-[var(--theme-purple)]' },
          { label: 'Contratados en la vista', count: hiredCount, icon: CheckCircle2, color: 'text-[var(--theme-success)]' },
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

      {/* Candidates List */}
      <div className="glass rounded-3xl overflow-visible">
        <nav aria-label="Vistas del directorio" className="flex flex-wrap gap-2 border-b border-[var(--border)] p-4 sm:px-6">
          {DIRECTORY_VIEWS.map(item=>(
            <Link key={item.key} href={item.key==='all'?'/recruitment':'/recruitment?view='+item.key}
              aria-current={view===item.key?'page':undefined}
              className={cn('rounded-xl px-4 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2',
                view===item.key?'bg-[var(--theme-hover)] text-[var(--foreground)] border border-[var(--border)]':'text-[var(--text-secondary)] hover:bg-[var(--theme-hover)]')}>
              {item.label}
            </Link>
          ))}
        </nav>
        {result===null?<p role="alert" className="p-6 text-sm text-[var(--theme-danger)]">No se pudo cargar el directorio. Actualiza la página para reintentar.</p>:
          <CandidateDirectoryResults key={view} heading={heading} rows={candidates.map(candidate=>{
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
          })}/>}
      </div>
    </div>
  );
}
