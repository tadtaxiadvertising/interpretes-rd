// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RecruitmentMetricsPage from './page';

const mocks = vi.hoisted(() => ({
  validateAction: vi.fn(),
  findProfile: vi.fn(),
  groupBy: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error('NEXT_REDIRECT:' + path); }),
}));

vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/auth/actions', () => ({ validateAction: mocks.validateAction }));
vi.mock('@/lib/prisma', () => ({
  default: {
    userProfile: { findUnique: mocks.findProfile },
    recruitmentApplication: { groupBy: mocks.groupBy },
  },
}));

describe('private recruitment metrics page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.validateAction.mockResolvedValue({ user: { role: 'admin', profileId: 'admin-test' } });
    mocks.findProfile.mockResolvedValue({ id: 'admin-test', role: 'admin' });
    mocks.groupBy.mockResolvedValue([]);
  });

  it('does not query data for anonymous visitors', async () => {
    mocks.validateAction.mockResolvedValue({ error: 'Unauthorized' });
    await expect(RecruitmentMetricsPage()).rejects.toThrow('NEXT_REDIRECT:/login');
    expect(mocks.findProfile).not.toHaveBeenCalled();
    expect(mocks.groupBy).not.toHaveBeenCalled();
  });

  it('rejects an actor with an untrusted profile', async () => {
    mocks.findProfile.mockResolvedValue({ id: 'different-profile', role: 'admin' });
    await expect(RecruitmentMetricsPage()).rejects.toThrow('NEXT_REDIRECT:/dashboard');
    expect(mocks.groupBy).not.toHaveBeenCalled();
  });

  it('queries only grouped statuses in a bounded cohort for an authorized admin', async () => {
    mocks.groupBy.mockResolvedValue([
      { status: 'APPLIED', _count: { _all: 7 } },
      { status: 'HIRED', _count: { _all: 3 } },
    ]);
    const html = renderToStaticMarkup(await RecruitmentMetricsPage());
    expect(mocks.validateAction).toHaveBeenCalledWith('admin');
    expect(mocks.groupBy).toHaveBeenCalledWith({
      by: ['status'], where: { createdAt: { gte: expect.any(Date), lte: expect.any(Date) } }, _count: { _all: true },
    });
    expect(html).toContain('Métricas de selección');
    expect(html).toContain('30');
    expect(html).toContain('Proporción contratada de esta cohorte');
  });

  it('distinguishes query failure from an empty cohort', async () => {
    mocks.groupBy.mockRejectedValueOnce(new Error('synthetic failure'));
    const html = renderToStaticMarkup(await RecruitmentMetricsPage());
    expect(html).toContain('No se pudieron consultar las métricas');
    expect(html).not.toContain('Proporción contratada de esta cohorte');
    const empty = renderToStaticMarkup(await RecruitmentMetricsPage());
    expect(empty).toContain('Sin datos');
  });
});
