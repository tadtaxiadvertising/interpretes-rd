import Link from 'next/link';
import { ArrowLeft, AudioLines, Library, ShieldCheck } from 'lucide-react';
import { notFound, redirect } from 'next/navigation';
import { resolveCurrentIdentity } from '@/lib/identity/resolve-user';
import prisma from '@/lib/prisma';
import { getAdminReviewUrl } from '@/lib/roleplay';
import { getReusableRoleplayAudio, getRoleplaySnapshotHash } from '@/lib/roleplay-library';
import { openingAssignmentConfigured } from '@/lib/roleplay/direct-upload-pilot-config';
import { roleplayLibraryContextQuery, roleplayLibraryReturnHref, type RoleplayLibraryContext } from '@/lib/roleplay-library-topics';
import { libraryReviewFindings, libraryAssignmentPreviewState } from '@/lib/roleplay-library-review';
import LibraryPlaybackGroup, { LibraryScenarioReviewCheck } from './LibraryPlaybackGroup';
import { ROLEPLAY_MAX_SCENARIOS } from '@/lib/roleplay-limits';

export const dynamic = 'force-dynamic';

export default async function RoleplayLibraryDetailPage({
  params, searchParams,
}: {
  params: Promise<{ sourceSessionId: string }>;
  searchParams?: Promise<RoleplayLibraryContext>;
}) {
  const identity = await resolveCurrentIdentity();
  if (!identity) redirect('/login');
  if (identity.role !== 'admin') redirect('/dashboard');
  const { sourceSessionId } = await params;
  const context = (await searchParams) ?? {};
  const reviewContext = roleplayLibraryContextQuery(context);
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  if (!supabaseUrl || !/^[a-zA-Z0-9_-]{5,120}$/.test(sourceSessionId)) notFound();

  const source = await prisma.roleplaySession.findUnique({
    where: { id: sourceSessionId },
    select: {
      id: true,
      status: true,
      createdAt: true,
      scenarios: {
        orderBy: { order: 'asc' },
        select: {
          id: true,
          order: true,
          title: true,
          baseAudioUrl: true,
          durationLimitSec: true,
          scriptPrompt: true,
          studioTurn: true,
          studioSpeaker: true,
          studioLanguage: true,
          sourceStartSec: true,
          sourceEndSec: true,
          expectedKeys: true,
        },
      },
    },
  });

  if (!source || source.status === 'DRAFT' || source.status === 'CANCELLED' ||
      source.scenarios.length === 0 || source.scenarios.length > ROLEPLAY_MAX_SCENARIOS) {
    notFound();
  }

  const reusable = getReusableRoleplayAudio(source.scenarios, supabaseUrl);
  if (!reusable) notFound();

  const fingerprint = getRoleplaySnapshotHash(source.scenarios);
  const visibility = await prisma.roleplayLibraryArchive.findUnique({
    where: { fingerprint },
    select: { archivedAt: true },
  });
  if (visibility?.archivedAt) notFound();

  const preview: Array<{ title: string; order: number; durationLimitSec: number | null; scriptPrompt: string | null; expectedKeys: string[]; studioTurn: number | null; studioSpeaker: string | null; studioLanguage: string | null; sourceStartSec: number | null; sourceEndSec: number | null; audioUrl: string | null }> = [];

  // Keep signed links scoped to this authenticated administrative page,
  // and do not block the entire preview if an old object has been deleted.
  for (let index = 0; index < source.scenarios.length; index++) {
    const scenario = source.scenarios[index];
    let audioUrl: string | null = null;
    try {
      audioUrl = await getAdminReviewUrl(reusable.kind === 'private' ? scenario.baseAudioUrl : reusable.paths[index]);
    } catch {
      // Storage exceptions may embed signed URLs or object keys. Log only
      // a stable category, never participant/scenario IDs or provider details.
      console.error('[ADMIN ROLEPLAY LIBRARY] Preview audio unavailable:', 'StorageError');
    }
    preview.push({
      title: scenario.title,
      order: scenario.order,
      durationLimitSec: scenario.durationLimitSec,
      scriptPrompt: scenario.scriptPrompt,
      expectedKeys: scenario.expectedKeys,
      studioTurn: scenario.studioTurn,
      studioSpeaker: scenario.studioSpeaker,
      studioLanguage: scenario.studioLanguage,
      sourceStartSec: scenario.sourceStartSec,
      sourceEndSec: scenario.sourceEndSec,
      audioUrl,
    });
  }

  const findings = preview.map(libraryReviewFindings);
  const assignment = libraryAssignmentPreviewState(preview, reusable.kind, openingAssignmentConfigured(process.env));
  const advisoryCount = findings.filter(items => items.length > 0).length;
  const assignmentHref = `/admin/roleplays/new?sourceSessionId=${encodeURIComponent(source.id)}${reviewContext ? '&' + reviewContext : ''}`;

  return (
    <div className="space-y-7">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <Link href={roleplayLibraryReturnHref(context)} prefetch={false} className="mb-3 inline-flex min-h-11 items-center gap-2 rounded-lg text-sm font-medium text-[var(--theme-link)] hover:underline focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]">
            <ArrowLeft size={16} /> Volver a la biblioteca
          </Link>
          <div className="mb-2 flex items-center gap-2 text-sm text-[var(--text-secondary)]"><Library size={17} /> Vista previa de plantilla</div>
          <h1 className="break-words text-3xl font-bold text-[var(--foreground)]">{preview[0]?.title ?? 'Roleplay'}</h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">{reusable.kind === 'private' ? 'Audio privado · Apertura bilingüe obligatoria' : 'Audio histórico público'}</p>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            {preview.length} escenarios · Creado el {source.createdAt.toLocaleDateString('es-DO')} · Estado de referencia: {source.status}
          </p>
        </div>
        {assignment.status === 'private-disabled' ? (
          <p className="max-w-xs rounded-xl border border-[var(--theme-control-border)] p-3 text-sm text-[var(--theme-warning)]">Asignación privada no habilitada. Puedes escuchar y revisar esta plantilla.</p>
        ) : assignment.status === 'open-form' ? (
          <Link href={assignmentHref}
            prefetch={false}
            className="theme-action-primary inline-flex min-h-11 items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold">
            <ShieldCheck size={17} /> Asignar esta plantilla
          </Link>
        ) : (
          <span className="rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-surface-muted)] px-4 py-3 text-sm text-[var(--theme-warning)]">
            No se generaron todos los enlaces de escucha: revisa los audios antes de asignar
          </span>
        )}
      </header>

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--theme-panel)] p-4">
        <p className="text-sm font-semibold text-[var(--foreground)]">Instantánea identificada</p>
        <p className="mt-2 break-all font-mono text-xs text-[var(--text-secondary)]">{fingerprint}</p>
        <p className="mt-2 text-xs text-[var(--text-secondary)]">
          La huella identifica referencias y metadatos de escenarios; no representa un checksum de los archivos MP3.
          Los enlaces de escucha se generan temporalmente y no modifican el ejercicio original.
        </p>
      </section>

      <LibraryPlaybackGroup key={source.id + ':' + fingerprint} renewal={{ sourceSessionId: source.id, fingerprint }} scenarios={preview.map((scenario, index) => ({ title: scenario.title, available: scenario.audioUrl !== null, reviewCount: findings[index].length }))}>
        {preview.map((scenario, index) => (
          <article key={index} id={`library-scenario-${index + 1}`} tabIndex={-1} aria-label={`Escenario ${index + 1}: ${scenario.title}`} className="scroll-mt-24 min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--theme-panel)] p-4 sm:p-5 focus:outline-2 focus:outline-[var(--theme-focus)] focus:outline-offset-2">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--theme-surface-muted)] text-sm font-bold text-[var(--theme-link)]">{index + 1}</span>
              <div className="min-w-0">
                <h2 className="break-words text-lg font-semibold text-[var(--foreground)]">{scenario.title}</h2>
                {(scenario.studioTurn || scenario.studioSpeaker || scenario.studioLanguage) && <p className="text-xs text-[var(--text-secondary)]">Turno {scenario.studioTurn ?? '—'} · {scenario.studioSpeaker ?? 'Hablante no indicado'} · {scenario.studioLanguage === 'en' ? 'Inglés' : scenario.studioLanguage === 'es' ? 'Español' : scenario.studioLanguage === 'mixed' ? 'Mixto' : 'Idioma no indicado'}{scenario.sourceStartSec !== null && scenario.sourceEndSec !== null ? ' · ' + scenario.sourceStartSec.toFixed(2) + 's–' + scenario.sourceEndSec.toFixed(2) + 's' : ''}</p>}
                <p className="text-xs text-[var(--text-secondary)]">
                  {scenario.durationLimitSec ? `Límite de respuesta: ${scenario.durationLimitSec} segundos` : 'Duración predeterminada'}
                </p>
              </div>
            </div>
            {findings[index].length > 0 && (
              <aside aria-label="Avisos de revisión editorial" className="mt-4 rounded-xl border border-[var(--theme-control-border)] p-3 text-sm">
                <h3 className="font-semibold text-[var(--theme-warning)]">Comprobar antes de reutilizar</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-[var(--text-secondary)]">
                  {findings[index].map(finding => <li key={finding.code}>{finding.message}</li>)}
                </ul>
              </aside>
            )}
            {scenario.audioUrl ? (
              <div className="mt-4">
                <p className="mb-2 flex items-center gap-2 text-sm text-[var(--text-secondary)]"><AudioLines size={16} /> Audio de referencia</p>
                <audio data-scenario-index={index} src={scenario.audioUrl} controls preload="none" className="w-full" aria-label={`Audio original de ${scenario.title}`} />
              </div>
            ) : (
              <p role="alert" className="mt-4 text-sm text-[var(--theme-warning)]">Este audio no está disponible para reproducción.</p>
            )}
            {scenario.scriptPrompt && (
              <div className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-4">
                <h3 className="text-sm font-semibold text-[var(--foreground)]">Instrucciones del escenario</h3>
                <p className="mt-2 whitespace-pre-wrap break-words text-sm text-[var(--text-secondary)]">{scenario.scriptPrompt}</p>
              </div>
            )}
            {scenario.expectedKeys.length > 0 && (
              <div className="mt-4">
                <h3 className="text-sm font-semibold text-[var(--foreground)]">Criterios de evaluación</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-[var(--text-secondary)]">
                  {scenario.expectedKeys.map((key, keyIndex) => <li key={keyIndex} className="break-words">{key}</li>)}
                </ul>
              </div>
            )}
            <LibraryScenarioReviewCheck index={index} available={scenario.audioUrl !== null} />
          </article>
        ))}
      </LibraryPlaybackGroup>

      <section aria-labelledby="library-assignment-summary" className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--theme-panel)] p-4 sm:p-5">
        <div>
          <h2 id="library-assignment-summary" className="text-lg font-semibold text-[var(--foreground)]">Continuar hacia la asignación</h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">Consulta el progreso manual en el panel de revisión. Las comprobaciones son temporales y no sustituyen las validaciones del formulario.</p>
        </div>
        <dl className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl bg-[var(--theme-surface-muted)] p-3">
            <dt className="text-sm text-[var(--text-secondary)]">Enlaces de escucha generados</dt>
            <dd className="mt-1 font-semibold tabular-nums text-[var(--foreground)]">{assignment.linkCount} de {assignment.total}</dd>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">No garantiza que cada archivo exista o pueda reproducirse.</p>
          </div>
          <div className="rounded-xl bg-[var(--theme-surface-muted)] p-3">
            <dt className="text-sm text-[var(--text-secondary)]">Escenarios con avisos editoriales</dt>
            <dd className="mt-1 font-semibold tabular-nums text-[var(--foreground)]">{advisoryCount} de {assignment.total}</dd>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">Los avisos permanecen aunque marques la comprobación manual.</p>
          </div>
        </dl>
        {assignment.status === 'open-form' ? (
          <div className="space-y-2">
            <p className="text-sm text-[var(--text-secondary)]">Puedes abrir el formulario y seleccionar un intérprete. La sesión aún no se ha creado; se comprobarán los requisitos de asignación correspondientes.</p>
            <Link href={assignmentHref} prefetch={false} className="theme-action-primary inline-flex min-h-11 items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold">
              <ShieldCheck size={17} /> Continuar a la asignación
            </Link>
          </div>
        ) : (
          <p className="rounded-xl border border-[var(--theme-control-border)] p-3 text-sm text-[var(--theme-warning)]">
            {assignment.status === 'missing-links'
              ? `No se generaron ${assignment.missingCount} de los enlaces de escucha. Comprueba la disponibilidad antes de continuar.`
              : 'La asignación privada todavía no está habilitada. Puedes seguir revisando el ejercicio, pero no omitir su protocolo de apertura.'}
          </p>
        )}
        <Link href={roleplayLibraryReturnHref(context)} prefetch={false} className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--theme-link)] hover:underline">Volver a los resultados de la biblioteca</Link>
      </section>
    </div>
  );
}
