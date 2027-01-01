// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  findMany: vi.fn(),
  findFirst: vi.fn(),
  payrollFindFirst: vi.fn(),
  create: vi.fn(),
  updateMany: vi.fn(),
  calculate: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({ default: { $transaction: mocks.transaction } }));
vi.mock('@/services/PayrollService', () => ({ calculateFullPayroll: mocks.calculate }));

import { generateUnprocessedPayroll } from './generate-unprocessed-payroll';

describe('generateUnprocessedPayroll transaction boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work({
      productionLog: { findMany: mocks.findMany, findFirst: mocks.findFirst, updateMany: mocks.updateMany },
      payrollRecord: { create: mocks.create, findFirst: mocks.payrollFindFirst },
    }));
    mocks.findFirst.mockResolvedValue(null);
    mocks.payrollFindFirst.mockResolvedValue(null);
    mocks.findMany.mockResolvedValue([
      { id: 31, date: new Date('2026-12-02T00:00:00.000Z') },
      { id: 33, date: new Date('2026-12-04T00:00:00.000Z') },
    ]);
    mocks.calculate.mockResolvedValue({
      totalMinutes: 60, grossTotal: 20, qualityBonus: 0, incentivesTotal: 0,
      penalidades: 0, transferDeduction: 0, netTotal: 20,
    });
    mocks.create.mockResolvedValue({ id: 'pay-synthetic' });
    mocks.updateMany.mockResolvedValue({ count: 2 });
  });

  it('calculates from exactly the selected logs and claims them inside one serializable transaction', async () => {
    await expect(generateUnprocessedPayroll(7)).resolves.toEqual({ id: 'pay-synthetic' });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
    expect(mocks.calculate).toHaveBeenCalledWith(
      7,
      new Date('2026-12-02T00:00:00.000Z'),
      new Date('2026-12-04T00:00:00.000Z'),
      expect.any(Object),
      [31, 33],
    );
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: [31, 33] }, interpreterId: 7, status: { not: 'PROCESSED' },
        isSettled: false, payrollRecordId: null,
      },
      data: { status: 'PROCESSED' },
    });
  });

  it('rolls back payroll creation when production claim is incomplete', async () => {
    mocks.updateMany.mockResolvedValueOnce({ count: 1 });
    await expect(generateUnprocessedPayroll(7)).rejects.toThrow(
      'Production logs changed while payroll was being generated',
    );
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it('does not create a payroll when every log was already processed', async () => {
    mocks.findMany.mockResolvedValueOnce([]);
    await expect(generateUnprocessedPayroll(7)).resolves.toBeNull();
    expect(mocks.calculate).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
