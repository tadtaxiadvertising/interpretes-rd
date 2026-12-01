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

export default async function InterpretersPage() {
  // Layouts and pages may render in parallel; authorize before querying sensitive directory fields.
  const actor = await getCurrentActor();
  if (!actor) redirect('/login');
  if (actor.role !== 'admin') redirect('/dashboard');
  if (!actor.profileId) redirect('/login');
  const interpreters = await getInterpreters();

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
