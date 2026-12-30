// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(), create: vi.fn(), calculate: vi.fn(),
  productionFindFirst: vi.fn(), payrollFindFirst: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({ default: { $transaction: mocks.transaction } }));
vi.mock('@/services/PayrollService', () => ({ calculateFullPayroll: mocks.calculate }));

import { createPayrollRecord } from './payroll';

describe('createPayrollRecord transaction consistency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work({
      productionLog: { findFirst: mocks.productionFindFirst },
      payrollRecord: { create: mocks.create, findFirst: mocks.payrollFindFirst },
    }));
    mocks.productionFindFirst.mockResolvedValue(null);
    mocks.payrollFindFirst.mockResolvedValue(null);
    mocks.calculate.mockResolvedValue({
      totalMinutes: 41, grossTotal: 41, qualityBonus: 0, incentivesTotal: 0,
      penalidades: 0, transferDeduction: 0, netTotal: 41,
    });
    mocks.create.mockResolvedValue({ id: 'payroll-synthetic' });
  });

  it('calculates and creates under one serializable transaction', async () => {
    const start = new Date('2026-12-01T00:00:00.000Z');
    const end = new Date('2026-12-15T00:00:00.000Z');
    await expect(createPayrollRecord(17, start, end)).resolves.toEqual({ id: 'payroll-synthetic' });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
    const tx = expect.any(Object);
    expect(mocks.calculate).toHaveBeenCalledWith(17, start, end, tx);
    expect(mocks.productionFindFirst).toHaveBeenCalledWith({
      where: { interpreterId: 17, date: { gte: start, lte: end }, OR: [{ payrollRecordId: { not: null } }, { isSettled: true }] },
      select: { id: true },
    });
    expect(mocks.payrollFindFirst).toHaveBeenCalledWith({
      where: { interpreterId: 17, periodStart: { lte: end }, periodEnd: { gte: start } },
      select: { id: true },
    });
    expect(mocks.create).toHaveBeenCalledWith({
      data: {
        interpreterId: 17,
        periodStart: start,
        periodEnd: end,
        totalMinutes: 41,
        grossTotal: 41,
        qualityBonus: 0,
        incentivesTotal: 0,
        penalidades: 0,
        transferDeduction: 0,
        netTotal: 41,
        status: 'Pendiente',
      },
    });
  });
});
