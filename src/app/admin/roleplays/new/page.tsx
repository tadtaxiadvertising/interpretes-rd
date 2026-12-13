import { readDirectUploadPilotConfig } from '@/lib/roleplay/direct-upload-pilot-config';
import { readCreationPilotConfig } from '@/lib/roleplay/creation-pilot-config';
import React from 'react';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentActor } from '@/lib/auth/current-actor';
import prisma from '@/lib/prisma';
import NewRoleplayForm from './NewRoleplayForm';
import { getReusableRoleplayAudio, getRoleplaySnapshotHash } from '@/lib/roleplay-library';
import { roleplayLibraryReturnHref, type RoleplayLibraryContext } from '@/lib/roleplay-library-topics';
import { ROLEPLAY_MAX_SCENARIOS } from '@/lib/roleplay-limits';
import { openingAssignmentEnabled, readOpeningRequirement } from '@/lib/roleplay/bilingual-opening-assignment';

// Data is read straight from Prisma instead of self-fetching the REST API:
// server components must not rely on internal HTTP calls (no cookie
// forwarding, and `/api/interpreters` / `/api/recruitment/candidates` do
// not exist — only the `/api/v1/*` routes do).
async function getInterpreters() {
  try {
    return await prisma.interpreter.findMany({
      where: { status: { in: ['Activo', 'Training', 'Probation'] } },
      select: { id: true, name: true, externalId: true, emailCorporativo: true, status: true },
      orderBy: { name: 'asc' },
      take: 500,
    });
  } catch {
    return [];
  }
}

async function getCandidates() {
  try {
    const candidates = await prisma.recruitmentCandidate.findMany({
      // Every candidate is individually selectable, irrespective of stage.
      // Bulk assignment independently checks open applications on the server.
      select: { id: true, name: true, email: true, applications: { orderBy: { createdAt: 'desc' }, take: 1, select: { status: true } } },
      orderBy: [{ fechaPostulacion: 'desc' }, { id: 'desc' }],
    });
    // Bounded batches of local lookups, not per-candidate Auth Admin calls. These
    // records are indicators only; they cannot prove a working login.
    let accountEmails: Set<string> | null = null;
    if (candidates.length) {
      try {
        const emails = [...new Set(candidates.map(candidate => candidate.email.toLowerCase().trim()))];
        const found = new Set<string>();
        for (let offset = 0; offset < emails.length; offset += 500) {
          const batch = emails.slice(offset, offset + 500);
          const [profiles, localUsers] = await Promise.all([
            prisma.userProfile.findMany({ where: { email: { in: batch } }, select: { email: true } }),
            prisma.rbacUser.findMany({ where: { email: { in: batch } }, select: { email: true } }),
          ]);
          for (const record of [...profiles, ...localUsers]) found.add(record.email.toLowerCase().trim());
        }
        accountEmails = found;
      } catch {
        // An unavailable account lookup must not hide candidates or imply readiness.
      }
    }
    return candidates.map(({ applications, ...candidate }) => ({
      ...candidate,
      applicationStatus: applications[0]?.status ?? null,
      localAccountRecord: accountEmails === null ? 'unknown' as const
        : accountEmails.has(candidate.email.toLowerCase().trim()) ? 'present' as const : 'missing' as const,
    }));
  } catch {
    return [];
  }
}

export default async function NewRoleplayPage({
  searchParams,
}: {
  searchParams: Promise<RoleplayLibraryContext & { candidateId?: string; sourceSessionId?: string; studioTransfer?: string }>;
}) {
  // Layouts and pages can render in parallel: authorize before loading the directory.
  const actor = await getCurrentActor();
  if (!actor || !actor.profileId) redirect('/login');
  if (actor.role !== 'admin') redirect('/dashboard');
  const context = await searchParams;
  const { candidateId, sourceSessionId, studioTransfer } = context;
  const libraryReturnHref = roleplayLibraryReturnHref(context);
  const storageUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const parsedCandidateId = candidateId && /^\d+$/.test(candidateId) ? Number(candidateId) : undefined;
  const [interpreters, candidates] = await Promise.all([
    getInterpreters(),
    getCandidates(),
  ]);
  const initialCandidateId = parsedCandidateId && candidates.some((candidate) => candidate.id === parsedCandidateId)
    ? parsedCandidateId
    : undefined;

  let librarySource: {
    id: string;
    fingerprint: string;
    requiresOpening?: boolean;
    audioKind?: 'private' | 'legacy';
    scenarios: Array<{ title: string; durationLimitSec: number | null; scriptPrompt: string | null; studioTurn: number | null; studioSpeaker: string | null; studioLanguage: string | null; sourceStartSec: number | null; sourceEndSec: number | null }>;
  } | undefined;

  if (sourceSessionId && /^[a-zA-Z0-9_-]{5,120}$/.test(sourceSessionId) && storageUrl) {
    const source = await prisma.roleplaySession.findUnique({
      where: { id: sourceSessionId },
      select: {
        status: true,
        scenarios: {
          orderBy: { order: 'asc' },
          select: { order: true, title: true, baseAudioUrl: true, durationLimitSec: true, scriptPrompt: true, studioTurn: true, studioSpeaker: true, studioLanguage: true, sourceStartSec: true, sourceEndSec: true, expectedKeys: true },
        },
      },
    });
    const reusable = source ? getReusableRoleplayAudio(source.scenarios, storageUrl) : null;
    if (source && source.status !== 'DRAFT' && source.status !== 'CANCELLED' &&
        source.scenarios.length > 0 && source.scenarios.length <= ROLEPLAY_MAX_SCENARIOS &&
        reusable) {
      const fingerprint = getRoleplaySnapshotHash(source.scenarios);
      const visibility = await prisma.roleplayLibraryArchive.findUnique({
        where: { fingerprint },
        select: { archivedAt: true },
      });
      if (!visibility?.archivedAt) librarySource = {
        id: sourceSessionId,
        fingerprint: getRoleplaySnapshotHash(source.scenarios),
        audioKind: reusable.kind,
        requiresOpening: reusable.kind === 'private' || (process.env.ROLEPLAY_BILINGUAL_OPENING_API_ENABLED === 'true'
          ? await readOpeningRequirement(prisma, sourceSessionId) : false),
        scenarios: source.scenarios.map(({ title, durationLimitSec, scriptPrompt, studioTurn, studioSpeaker, studioLanguage, sourceStartSec, sourceEndSec }) => ({ title, durationLimitSec, scriptPrompt, studioTurn, studioSpeaker, studioLanguage, sourceStartSec, sourceEndSec })),
      };
    }
  }
  return (
    <div className="min-h-screen bg-[var(--background)] py-12 px-4">
      <div className="max-w-3xl mx-auto">
        <div className="flex items-center gap-4 mb-8">
          <Link 
            href="/admin/roleplays"
            className="p-2 hover:bg-[var(--theme-hover)] rounded-xl transition-colors text-[var(--text-secondary)] hover:text-[var(--foreground)]"
          >
            <ArrowLeft size={20} />
          </Link>
          <div>
            <h1 className="text-3xl font-bold text-[var(--foreground)]">{librarySource ? 'Asignar ejercicio de la biblioteca' : 'Crear sesión de práctica'}</h1>
            <p className="text-[var(--text-secondary)]">{librarySource ? 'Reutiliza un ejercicio sin volver a cargar el audio' : 'Asigna ejercicios y audios a los participantes'}</p>
          </div>
        </div>

        <nav aria-label="Herramientas de creación" className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold text-[var(--theme-link)]">
          {librarySource && <Link href={libraryReturnHref} prefetch={false} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline">Biblioteca (nueva pestaña)</Link>}
          <Link href="/admin/roleplays/studio" prefetch={false} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline">Audio Studio (nueva pestaña)</Link>
          <Link href="/admin/roleplays/creation-readiness" prefetch={false} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline">Diagnóstico y recuperación (nueva pestaña)</Link>
        </nav>
        {librarySource?.requiresOpening && !openingAssignmentEnabled() ? (
          <div role="alert" className="rounded-2xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-6">
            <p className="font-semibold text-[var(--foreground)]">La asignación privada todavía no está habilitada</p>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">Puedes revisar la plantilla en la biblioteca. No se permite omitir su protocolo de apertura.</p>
            <Link href={libraryReturnHref} prefetch={false} className="mt-4 inline-block text-[var(--theme-link)] underline">Volver a la biblioteca</Link>
          </div>
        ) : sourceSessionId && !librarySource ? (
          <div role="alert" className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-6">
            <p className="font-semibold text-[var(--theme-warning)]">La plantilla solicitada no está disponible</p>
            <p className="mt-2 text-sm text-[var(--theme-warning)]">Puede haber cambiado, no tener audios reutilizables o haber sido retirada.</p>
            <Link href={libraryReturnHref} prefetch={false} className="mt-4 inline-block text-[var(--theme-link)] underline">Volver a la biblioteca</Link>
          </div>
        ) : (
          <NewRoleplayForm interpreters={interpreters} candidates={candidates}
            initialCandidateId={initialCandidateId} librarySource={librarySource} libraryReturnHref={libraryReturnHref}
            studioTransfer={!sourceSessionId && typeof studioTransfer === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(studioTransfer) ? studioTransfer : undefined}
            preferGuidedStudioTransfer
            editorialTopicsEnabled={process.env.ROLEPLAY_LIBRARY_EDITORIAL_TOPICS_ENABLED === 'true'}
            customGroupPublicationEnabled={process.env.ROLEPLAY_CUSTOM_GROUP_PUBLICATION_ENABLED === 'true'}
            openingAssignmentEnabled={openingAssignmentEnabled()}
            creationRecoveryEnabled={readCreationPilotConfig(process.env).keyedCreationEnabled}
            receiptRecoveryEnabled={readCreationPilotConfig(process.env).receiptsEnabled}
            directUploadEnabled={openingAssignmentEnabled() && readDirectUploadPilotConfig(process.env).directStagesConfigured} />
        )}
      </div>
    </div>
  );
}