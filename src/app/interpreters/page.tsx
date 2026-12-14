import React from 'react';
import {
  Users,
  Search,
  Filter,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { AddInterpreterButton } from '@/components/AddInterpreterButton';
import { InterpreterActions } from '@/components/InterpreterActions';
import { ExportInterpretersButton } from '@/components/ExportInterpretersButton';
import { BankingInfoCard } from '@/components/admin/BankingInfoCard';
import prisma from '@/lib/prisma';
import { getCurrentActor } from '@/lib/auth/current-actor';
import { redirect } from 'next/navigation';
import { getEffectiveLogMinutes, getMonthBounds, getMonthBoundsForPeriod } from '@/lib/interpreter-metrics';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import { readObservedOnlineMonth } from '@/lib/observed-online-persistence';

export const dynamic = 'force-dynamic';

async function getInterpreters() {
  try {
    const interpreters = await prisma.interpreter.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        externalId: true,
        name: true,
        status: true,
        realtimeStatus: true,
        campaign: true,
        languageA: true,
        languageB: true,
        tariffPerMinute: true,
        monthlyGoal: true,
        emailCorporativo: true,
        pais: true,
        metodoPago: true,
        cuentaPago: true,
        documentosCompleto: true,
        notas: true,
        banco: true,
        tipoCuenta: true,
        cedulaRnc: true,
        updatedAt: true,
        createdAt: true,
        userProfile: {
          select: {
            id: true,
            onboardingComplete: true,
          },
        },
      }
    });
    return interpreters as any[];
  } catch (error) {
    console.error('Error fetching interpreters from DB:', error);
    return [];
  }
}

type MonthlyProduction = { minutes: number; records: number };

function formatMinutes(minutes: number) {
  const sign = minutes < 0 ? '-' : '';
  const absolute = Math.abs(minutes);
  return `${sign}${Math.floor(absolute / 60)} h ${absolute % 60} min`;
}

async function getMonthlyProduction(interpreterIds: number[], period: string) {
  const totals = new Map<number, MonthlyProduction>();
  if (interpreterIds.length === 0) return totals;

  const { startOfMonth, endOfMonth } = getMonthBoundsForPeriod(period);
  try {
    const logs = await prisma.productionLog.findMany({
      where: {
        interpreterId: { in: interpreterIds },
        date: { gte: startOfMonth, lte: endOfMonth },
      },
      select: { interpreterId: true, interpretedMinutes: true, verifiedMinutes: true },
    });
    for (const log of logs) {
      if (log.interpreterId === null) continue;
      const current = totals.get(log.interpreterId) ?? { minutes: 0, records: 0 };
      current.minutes += getEffectiveLogMinutes(log);
      current.records += 1;
      totals.set(log.interpreterId, current);
    }
    return totals;
  } catch (error) {
    console.error('[INTERPRETERS] Monthly production unavailable:', safeServerErrorCategory(error));
    return null;
  }
}

export default async function InterpretersPage({ searchParams }: {
  searchParams?: Promise<{ month?: string | string[] }>;
}) {
  // Layouts and pages may render in parallel; authorize before querying sensitive directory fields.
  const actor = await getCurrentActor();
  if (!actor) redirect('/login');
  if (actor.role !== 'admin') redirect('/dashboard');
  if (!actor.profileId) redirect('/login');
  const currentPeriod = getMonthBounds().startOfMonth.toISOString().slice(0, 7);
  const requestedPeriod = (await searchParams)?.month;
  const period = typeof requestedPeriod === 'string' &&
    /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(requestedPeriod) &&
    requestedPeriod <= currentPeriod ? requestedPeriod : currentPeriod;
  const interpreters = await getInterpreters();
  const interpreterIds = interpreters.map(interpreter => interpreter.id);
  const production = await getMonthlyProduction(interpreterIds, period);
  const online = await readObservedOnlineMonth(interpreterIds, period);
  const totalMinutes = production === null ? null :
    Array.from(production.values()).reduce((sum, item) => sum + item.minutes, 0);

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-700">
      <header className="flex flex-wrap justify-between items-center gap-4">
        <div>
          <h2 className="text-2xl sm:text-3xl font-bold text-[var(--foreground)]">Directorio de intérpretes</h2>
          <p className="text-[var(--text-secondary)]">Consulta y administra el directorio de intérpretes.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <ExportInterpretersButton data={interpreters} />
          <AddInterpreterButton />
        </div>
      </header>

      <section aria-label="Producción mensual" className="rounded-3xl border border-[var(--border)] bg-[var(--theme-panel)] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="font-bold text-[var(--foreground)]">Producción mensual registrada</h3>
            <p className="mt-1 text-xl font-bold tabular-nums text-[var(--foreground)]">
              {totalMinutes === null ? 'No disponible' : production?.size === 0 ? 'Sin registros' : formatMinutes(totalMinutes)}
            </p>
            <p className="text-sm text-[var(--text-secondary)]">Minutos de interpretación, priorizando los verificados. No incluye el tiempo online.</p>
          </div>
          <form method="get" className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm text-[var(--text-secondary)]">
              Mes de consulta
              <input type="month" name="month" defaultValue={period} max={currentPeriod}
                className="rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] p-2 text-[var(--theme-control-text)]" />
            </label>
            <button type="submit" className="theme-action-secondary rounded-xl px-4 py-2 font-medium">Consultar</button>
          </form>
        </div>
        {production === null && <p role="status" className="mt-3 text-sm text-[var(--theme-warning)]">No se pudo consultar la producción. El directorio sigue disponible.</p>}
      </section>

      {/* Filters & Search */}
      <div className="flex flex-col md:flex-row gap-4 items-center">
        <div className="flex-1 relative w-full">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" size={18} />
          <input
            type="text"
            aria-label="Buscar por nombre, ID o campaña"
            placeholder="Buscar por nombre, ID o campaña..."
            className="w-full rounded-2xl border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] py-3 pl-12 pr-4 text-[var(--theme-control-text)] placeholder:text-[var(--text-secondary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-focus)] transition-colors"
          />
        </div>
        <div className="flex items-center gap-2 w-full md:w-auto overflow-x-auto pb-2 md:pb-0 hide-scrollbar">
          <button className="whitespace-nowrap px-4 py-2 bg-blue-500/10 text-[var(--theme-active)] border border-blue-500/30 rounded-full text-sm font-medium transition-colors">
            Todos
          </button>
          <button className="whitespace-nowrap px-4 py-2 bg-[var(--theme-panel)] text-[var(--text-secondary)] border border-[var(--border)] hover:bg-[var(--theme-hover)] rounded-full text-sm font-medium transition-colors">
            OPI Medical
          </button>
          <button className="whitespace-nowrap px-4 py-2 bg-[var(--theme-panel)] text-[var(--text-secondary)] border border-[var(--border)] hover:bg-[var(--theme-hover)] rounded-full text-sm font-medium transition-colors">
            Spanish
          </button>
          <button className="flex items-center gap-2 whitespace-nowrap px-4 py-2 bg-[var(--theme-panel)] text-[var(--text-secondary)] border border-[var(--border)] hover:bg-[var(--theme-hover)] rounded-full text-sm font-medium transition-colors ml-auto md:ml-2">
            <Filter size={16} />
            Más filtros
          </button>
        </div>
      </div>

      {/* Interpreters Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-6">
        {interpreters.map((interpreter) => {
          const isActive = interpreter.status === 'Activo';
          const monthly = production?.get(interpreter.id);
          const onlineMs = online.status === 'ready' ? online.byId.get(interpreter.id) : undefined;
          const onlineLabel = online.status === 'disabled' ? 'Medición no habilitada' :
            online.status === 'unavailable' ? 'No disponible' :
            onlineMs === undefined ? 'Sin registros' :
            onlineMs === 0 ? 'Evidencia insuficiente' :
            onlineMs < 60000 ? 'Menos de 1 min' : formatMinutes(Math.floor(onlineMs / 60000));
          return (
            <div key={interpreter.id} className="group relative overflow-visible rounded-3xl border border-[var(--border)] bg-[var(--theme-panel)] p-5 sm:p-6 transition-colors duration-300 hover:bg-[var(--theme-hover)] hover:border-blue-500/30 focus-within:z-30">
              <div className="absolute top-0 right-0 z-10 p-2 opacity-100 sm:p-4 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity">
                <InterpreterActions interpreter={interpreter} />
              </div>

              <div className="flex items-start gap-4 mb-4">
                <div className="relative">
                  <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-blue-500/20 to-red-500/10 flex items-center justify-center text-[var(--theme-active)] font-bold text-xl border border-[var(--border)]">
                    {interpreter.name.charAt(0)}
                  </div>
                  {isActive && (
                    <div className="absolute -bottom-1 -right-1 w-4 h-4 bg-[var(--theme-panel)] rounded-full flex items-center justify-center">
                      <div className="w-2.5 h-2.5 bg-[var(--theme-success)] rounded-full motion-safe:animate-pulse" />
                    </div>
                  )}
                </div>
                <div>
                  <h3 className="font-bold text-[var(--foreground)] text-lg group-hover:text-[var(--theme-active)] transition-colors line-clamp-1">
                    {interpreter.name}
                  </h3>
                  <p className="text-sm text-[var(--text-tertiary)] flex items-center gap-1 font-mono">
                    ID: {interpreter.externalId}
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-[var(--text-secondary)]">Estado</span>
                  <span className={cn(
                    "px-3 py-1 rounded-full text-xs font-bold",
                    isActive ? "bg-emerald-500/10 text-[var(--theme-success)] border border-emerald-500/20" :
                      interpreter.status === 'Probation' ? "bg-amber-500/10 text-[var(--theme-warning)] border border-amber-500/20" :
                        "bg-slate-500/10 text-[var(--text-secondary)] border border-slate-500/20"
                  )}>
                    {interpreter.status}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-sm text-[var(--text-secondary)]">Campaña</span>
                  <span className="text-sm text-[var(--text-secondary)] font-medium truncate max-w-[120px] text-right">
                    {interpreter.campaign || 'Sin asignar'}
                  </span>
                </div>

                <div className="flex items-center justify-between pt-3 border-t border-[var(--border)]">
                  <div className="flex flex-col">
                    <span className="text-xs text-[var(--text-tertiary)] font-bold uppercase tracking-tighter">Tarifa</span>
                    <p className="text-[var(--foreground)] font-mono font-bold">RD${(parseFloat(interpreter.tariffPerMinute.toString()) * 60).toFixed(2)}<span className="text-xs text-[var(--text-tertiary)]">/h</span></p>
                  </div>
                  <div className="text-right">
                    <span className="text-xs text-[var(--text-tertiary)] font-bold uppercase tracking-tighter">Meta</span>
                    <p className="text-[var(--theme-active)] font-mono font-bold">{Math.round((interpreter.monthlyGoal || 2000) / 60)}h<span className="text-xs text-[var(--text-tertiary)]">/mes</span></p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                  <div>
                    <p className="text-sm text-[var(--text-secondary)]">Tiempo trabajado</p>
                    <p className="text-xs text-[var(--text-tertiary)]">{period} · Interpretación registrada</p>
                  </div>
                  <p className="text-right font-bold tabular-nums text-[var(--foreground)]">
                    {production === null ? 'No disponible' : monthly ? formatMinutes(monthly.minutes) : 'Sin registros'}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                  <div>
                    <p className="text-sm text-[var(--text-secondary)]">Tiempo online observado</p>
                    <p className="text-xs text-[var(--text-tertiary)]">Estimado · Cobertura puede ser parcial</p>
                  </div>
                  <p className="text-right font-bold tabular-nums text-[var(--foreground)]">{onlineLabel}</p>
                </div>

                {/* Payroll / Banking Info */}
                {interpreter.userProfile?.id && (
                  <BankingInfoCard
                    userId={interpreter.userProfile.id}
                    bankName={interpreter.banco}
                    bankAccount={interpreter.cuentaPago}
                    bankAccountType={interpreter.tipoCuenta}
                    bankCedula={interpreter.cedulaRnc}
                    onboardingComplete={interpreter.documentosCompleto}
                    compact
                  />
                )}

                {/* Fixed Action Button */}
                <div className="pt-2">
                  <AddInterpreterButton
                    label="Ajustar Meta y Perfil"
                    mode="edit"
                    initialData={interpreter}
                  />
                </div>
              </div>
            </div>
          );
        })}

        {interpreters.length === 0 && (
          <div className="col-span-full rounded-3xl border border-dashed border-[var(--border)] bg-[var(--theme-panel)] p-8 sm:p-20 text-center">
            <Users size={48} className="mx-auto text-[var(--text-tertiary)] mb-4" />
            <p className="text-[var(--text-tertiary)] font-medium">No se encontraron intérpretes.</p>
          </div>
        )}
      </div>
    </div>
  );
}
