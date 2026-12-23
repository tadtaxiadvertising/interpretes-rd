import Link from 'next/link';
import { redirect } from 'next/navigation';
import prisma from '@/lib/prisma';
import { validateAction } from '@/lib/auth/actions';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import { recruitmentCohortWindow, summarizeRecruitmentCohort } from '@/lib/recruitment/cohort-metrics';

export const dynamic = 'force-dynamic';

export default async function RecruitmentMetricsPage() {
  // Authorize before the aggregate query; the enclosing layout is not the gate.
  const auth = await validateAction('admin');
  if ('error' in auth || auth.user.role !== 'admin' || !auth.user.profileId) redirect('/login');
  const profile = await prisma.userProfile.findUnique({
    where: { id: auth.user.profileId }, select: { id: true, role: true },
  });
  if (!profile || profile.id !== auth.user.profileId || profile.role !== 'admin') redirect('/dashboard');

  const now = new Date();
  const period = recruitmentCohortWindow(now);
  let metrics: ReturnType<typeof summarizeRecruitmentCohort> | null = null;
  try {
    const rows = await prisma.recruitmentApplication.groupBy({
      by: ['status'],
      where: { createdAt: period },
      _count: { _all: true },
    });
    metrics = summarizeRecruitmentCohort(rows);
  } catch (error) {
    console.error('[recruitment-cohort] query failed:', safeServerErrorCategory(error));
  }

  const format = new Intl.NumberFormat('es-DO');
  const percent = new Intl.NumberFormat('es-DO', { style: 'percent', maximumFractionDigits: 1 });
  const date = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeZone: 'America/Santo_Domingo' });

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <Link href="/recruitment" className="text-sm font-semibold text-[var(--theme-link)] underline underline-offset-2">Volver al directorio</Link>
        <h2 className="text-2xl font-bold text-[var(--foreground)] sm:text-3xl">Métricas de selección</h2>
        <p className="text-sm text-[var(--text-secondary)]">Postulaciones creadas durante los últimos 30 días, según su estado actual.</p>
        <p className="text-xs text-[var(--text-secondary)]">{date.format(period.gte)} – {date.format(period.lte)} · Últimas 720 horas</p>
      </header>
      {metrics === null ? (
        <p role="alert" className="glass rounded-2xl p-5 text-[var(--theme-danger)]">No se pudieron consultar las métricas. Actualiza la página para reintentar.</p>
      ) : (
        <section aria-label="Resumen de postulaciones" className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[
            ['Postulaciones', metrics.total],
            ['En proceso', metrics.active],
            ['Contratadas', metrics.hired],
            ['Cerradas sin contratación', metrics.closed],
          ].map(([label, value]) => (
            <article key={label} className="glass min-w-0 rounded-2xl border border-[var(--border)] p-5">
              <h3 className="text-sm font-semibold text-[var(--text-secondary)]">{label}</h3>
              <p className="mt-2 text-3xl font-bold tabular-nums text-[var(--foreground)]">{format.format(Number(value))}</p>
            </article>
          ))}
          <article className="glass rounded-2xl border border-[var(--border)] p-5 sm:col-span-2 xl:col-span-4">
            <h3 className="font-semibold text-[var(--foreground)]">Proporción contratada de esta cohorte</h3>
            <p className="mt-2 text-3xl font-bold tabular-nums text-[var(--foreground)]">{metrics.hiredRate === null ? 'Sin datos' : percent.format(metrics.hiredRate)}</p>
            <p className="mt-2 text-sm leading-6 text-[var(--text-secondary)]">Contratadas divididas entre todas las postulaciones del período. Incluye casos aún en proceso: no es la tasa final de contratación ni la conversión de visitantes a postulantes.</p>
          </article>
        </section>
      )}
      <p className="text-sm leading-6 text-[var(--text-secondary)]">Solo se cuentan expedientes con una postulación registrada. Los datos son agregados y no dependen de la página cargada del directorio. No se recopilan visitas, identificadores de navegador ni datos adicionales.</p>
    </div>
  );
}
