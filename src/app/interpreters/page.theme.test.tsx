import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ listInterpreters: vi.fn(), listProduction: vi.fn(), actor: vi.fn() }));
vi.mock('@/lib/auth/current-actor', () => ({ getCurrentActor: m.actor }));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error('REDIRECT:' + path); } }));
vi.mock('@/lib/prisma', () => ({
  default: { interpreter: { findMany: m.listInterpreters }, productionLog: { findMany: m.listProduction } },
}));
vi.mock('@/components/AddInterpreterButton', () => ({
  AddInterpreterButton: () => <button type="button">Agregar intérprete</button>,
}));
vi.mock('@/components/ExportInterpretersButton', () => ({
  ExportInterpretersButton: () => <button type="button">Exportar</button>,
}));
vi.mock('@/components/InterpreterActions', () => ({
  InterpreterActions: () => <button type="button">Acciones</button>,
}));
vi.mock('@/components/admin/BankingInfoCard', () => ({
  BankingInfoCard: () => null,
}));
import InterpretersPage from './page';

describe('Interpreter directory themes', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.listProduction.mockResolvedValue([]);
    m.actor.mockResolvedValue({ userId: 'admin-account', profileId: 'profile-1', role: 'admin' });
  });

  it('retains visible semantic surfaces and search labels when empty', async () => {
    m.listInterpreters.mockResolvedValue([]);
    const markup = renderToStaticMarkup(await InterpretersPage({}));
    expect(markup).toContain('Directorio de intérpretes');
    expect(markup).toContain('aria-label="Buscar por nombre, ID o campaña"');
    expect(markup).toContain('bg-[var(--theme-panel)]');
    expect(markup).toContain('text-[var(--foreground)]');
  });

  it('keeps interpreter actions visible to touch users and focus users', async () => {
    m.listInterpreters.mockResolvedValue([{
      id: 14, name: 'María Pérez', externalId: 'RD14',
      status: 'Activo', campaign: 'Medical', tariffPerMinute: 0.2,
      monthlyGoal: 1800, userProfile: null,
    }]);
    const markup = renderToStaticMarkup(await InterpretersPage({}));
    expect(markup).toContain('María Pérez');
    expect(markup).toContain('sm:group-focus-within:opacity-100');
    expect(markup).toContain('opacity-100');
    expect(markup).toContain('text-[var(--theme-success)]');
  });
  const directoryFixture = [
    { id: 14, name: 'Intérprete A', externalId: 'RD14', status: 'Activo', tariffPerMinute: 0.2, monthlyGoal: 1800, userProfile: null },
    { id: 15, name: 'Intérprete B', externalId: 'RD15', status: 'Activo', tariffPerMinute: 0.2, monthlyGoal: 1800, userProfile: null },
    { id: 16, name: 'Intérprete C', externalId: 'RD16', status: 'Activo', tariffPerMinute: 0.2, monthlyGoal: 1800, userProfile: null },
  ];

  it('shows registered minutes per interpreter and totals, with verified zero taking precedence', async () => {
    m.listInterpreters.mockResolvedValue(directoryFixture);
    m.listProduction.mockResolvedValue([
      { interpreterId: 14, interpretedMinutes: 120, verifiedMinutes: 65 },
      { interpreterId: 14, interpretedMinutes: 25, verifiedMinutes: null },
      { interpreterId: 15, interpretedMinutes: 500, verifiedMinutes: 0 },
    ]);
    const markup = renderToStaticMarkup(await InterpretersPage({ searchParams: Promise.resolve({ month: '2025-12' }) }));
    expect(markup).toContain('Producción mensual registrada');
    expect(markup.match(/1 h 30 min/g)).toHaveLength(2);
    expect(markup).toContain('0 h 0 min');
    expect(markup).toContain('Sin registros');
    expect(m.listProduction).toHaveBeenCalledTimes(1);
    expect(m.listProduction).toHaveBeenCalledWith({
      where: { interpreterId: { in: [14, 15, 16] }, date: {
        gte: new Date('2025-12-01T00:00:00Z'),
        lte: new Date('2025-12-31T23:59:59.999Z'),
      } },
      select: { interpreterId: true, interpretedMinutes: true, verifiedMinutes: true },
    });
  });

  it.each([{ month: '2025-13' }, { month: 'bad' }, { month: '9999-01' }, { month: ['2025-12', '2025-11'] }])('falls back to the current Dominican month for invalid input %j', async ({ month }) => {
    m.listInterpreters.mockResolvedValue(directoryFixture);
    const { getMonthBounds } = await import('@/lib/interpreter-metrics');
    const { startOfMonth, endOfMonth } = getMonthBounds();
    await InterpretersPage({ searchParams: Promise.resolve({ month }) });
    expect(m.listProduction.mock.calls[0][0].where.date).toEqual({ gte: startOfMonth, lte: endOfMonth });
  });

  it('keeps the directory usable and does not present zero on production read failure', async () => {
    m.listInterpreters.mockResolvedValue(directoryFixture);
    m.listProduction.mockRejectedValue(new Error('synthetic failure'));
    const markup = renderToStaticMarkup(await InterpretersPage({}));
    expect(markup).toContain('Intérprete A');
    expect(markup).toContain('No disponible');
    expect(markup).toContain('El directorio sigue disponible');
    expect(markup).not.toContain('0 h 0 min');
  });

  it.each([null, { role: 'interpreter', profileId: 'profile-1' }, { role: 'candidate', profileId: 'profile-1' }, { role: 'admin', profileId: null }])('denies direct directory reads for invalid actor %j', async actor => {
    m.actor.mockResolvedValueOnce(actor);
    await expect(InterpretersPage({})).rejects.toThrow(actor && actor.role !== 'admin' ? 'REDIRECT:/dashboard' : 'REDIRECT:/login');
    expect(m.listInterpreters).not.toHaveBeenCalled();
    expect(m.listProduction).not.toHaveBeenCalled();
  });
});
