import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  validateAction: vi.fn(),
  interpreterFindMany: vi.fn(),
  payrollFindFirst: vi.fn(),
  createPayrollRecord: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth/actions', () => ({ validateAction: m.validateAction }));
vi.mock('@/lib/prisma', () => ({
  default: {
    interpreter: { findMany: m.interpreterFindMany },
    payrollRecord: { findFirst: m.payrollFindFirst },
  },
}));
vi.mock('@/lib/payroll', () => ({
  createPayrollRecord: m.createPayrollRecord,
}));
vi.mock('@/services/PayrollService', () => ({
  refreshPayrollRecord: vi.fn(),
}));
vi.mock('next/cache', () => ({
  revalidatePath: m.revalidatePath,
}));

import { generatePayrollPeriod } from './payroll';

describe('generatePayrollPeriod safe error boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.validateAction.mockResolvedValue({ user: { userId: 'admin-1', role: 'admin' } });
    m.interpreterFindMany.mockResolvedValue([{ id: 7 }]);
    m.payrollFindFirst.mockResolvedValue(null);
    m.createPayrollRecord.mockResolvedValue(undefined);
  });

  it.each([
    { instant: '2027-01-01T03:59:59.999Z', month: '2026-12' },
    { instant: '2027-01-01T04:00:00.000Z', month: '2027-01' },
    { instant: '2028-03-01T03:59:59.999Z', month: '2028-02' },
    { instant: '2028-03-01T04:00:00.000Z', month: '2028-03' },
    { instant: '2027-01-25T12:00:00.000Z', month: '2027-01' },
  ])('defaults to the first half of operational month $month at $instant', async ({ instant, month }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(instant));
      const result = await generatePayrollPeriod();
      const periodStart = new Date(month + '-01T00:00:00.000Z');
      const periodEnd = new Date(month + '-15T00:00:00.000Z');
      expect(result.success).toBe(true);
      expect(m.payrollFindFirst).toHaveBeenCalledExactlyOnceWith({
        where: { interpreterId: 7, periodStart, periodEnd },
        select: { id: true },
      });
      expect(m.createPayrollRecord).toHaveBeenCalledExactlyOnceWith(7, periodStart, periodEnd);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves explicitly selected calendar dates across an operational year boundary', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2027-01-01T02:00:00.000Z'));
      const periodStart = new Date('2027-02-16T00:00:00.000Z');
      const periodEnd = new Date('2027-02-28T00:00:00.000Z');
      expect((await generatePayrollPeriod(periodStart, periodEnd)).success).toBe(true);
      expect(m.createPayrollRecord).toHaveBeenCalledExactlyOnceWith(7, periodStart, periodEnd);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['start', 'end'])('preserves the supplied %s and fills only the omitted date', async (which) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2027-01-01T02:00:00.000Z'));
      const chosenStart = new Date('2026-12-03T00:00:00.000Z');
      const chosenEnd = new Date('2026-12-12T00:00:00.000Z');
      expect((await generatePayrollPeriod(
        which === 'start' ? chosenStart : undefined,
        which === 'end' ? chosenEnd : undefined,
      )).success).toBe(true);
      expect(m.createPayrollRecord).toHaveBeenCalledExactlyOnceWith(
        7,
        which === 'start' ? chosenStart : new Date('2026-12-01T00:00:00.000Z'),
        which === 'end' ? chosenEnd : new Date('2026-12-15T00:00:00.000Z'),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a reversed period resulting from a supplied date and an operational default', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2027-01-01T02:00:00.000Z'));
      const result = await generatePayrollPeriod(new Date('2027-01-01T00:00:00.000Z'));
      expect(result).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
      expect(m.interpreterFindMany).not.toHaveBeenCalled();
      expect(m.payrollFindFirst).not.toHaveBeenCalled();
      expect(m.createPayrollRecord).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses non-admin actions before any payroll query', async () => {
    m.validateAction.mockResolvedValueOnce({ error: 'Forbidden', code: 'FORBIDDEN' });
    const res = await generatePayrollPeriod();
    expect(res.success).toBe(false);
    expect(m.interpreterFindMany).not.toHaveBeenCalled();
    expect(m.payrollFindFirst).not.toHaveBeenCalled();
    expect(m.createPayrollRecord).not.toHaveBeenCalled();
  });

  it('redacts database connection information from errors and logs', async () => {
    m.interpreterFindMany.mockRejectedValueOnce(
      new Error('postgresql://user:PRIVATE_SECRET@internal-db.invalid/payroll'),
    );
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await generatePayrollPeriod();
      expect(res).toEqual({
        success: false,
        error: 'Failed to generate payroll',
        code: 'INTERNAL_ERROR',
      });
      expect(JSON.stringify(res)).not.toMatch(/PRIVATE_SECRET|internal-db\.invalid|postgresql:/);
      expect(error).toHaveBeenCalledWith('Failed to generate payroll:', 'Error');
      expect(JSON.stringify(error.mock.calls)).not.toMatch(/PRIVATE_SECRET|internal-db\.invalid|postgresql:/);
      expect(m.revalidatePath).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it('preserves useful partial-failure counts while redacting interpreter-specific database exceptions', async () => {
    m.interpreterFindMany.mockResolvedValue([{ id: 7 }, { id: 9 }]);
    m.createPayrollRecord.mockRejectedValueOnce(
      new Error('PRIVATE_SECRET connection at internal-db.invalid'),
    );
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await generatePayrollPeriod();
      expect(res).toMatchObject({ success: false, code: 'INTERNAL_ERROR' });
      expect(res.error).toContain('1 registros creados y 1 fallidos');
      expect(JSON.stringify(res)).not.toContain('PRIVATE_SECRET');
      expect(error).toHaveBeenCalledWith('[PAYROLL] Generation failed:', 'Error');
      expect(JSON.stringify(error.mock.calls)).not.toMatch(/PRIVATE_SECRET|internal-db\.invalid/);
      expect(m.revalidatePath).toHaveBeenCalledWith('/payroll');
    } finally {
      error.mockRestore();
    }
  });

  it('returns a validation error without querying payroll when a date is invalid', async () => {
    const res = await generatePayrollPeriod(new Date(Number.NaN));
    expect(res).toEqual({
      success: false,
      error: 'Invalid payroll period input',
      code: 'VALIDATION_ERROR',
    });
    expect(m.interpreterFindMany).not.toHaveBeenCalled();
  });

  it('treats only an exact interpreter-period row as an idempotent P2002 race', async () => {
    m.payrollFindFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'payroll-winner' });
    m.createPayrollRecord.mockRejectedValueOnce({ code: 'P2002' });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await generatePayrollPeriod();
      expect(res.success).toBe(true);
      expect(m.payrollFindFirst).toHaveBeenCalledTimes(2);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it('does not accept an unrelated P2002 when the requested period row is absent', async () => {
    m.payrollFindFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    m.createPayrollRecord.mockRejectedValueOnce({ code: 'P2002', meta: { target: ['reconciliation_hash'] } });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await generatePayrollPeriod();
      expect(res.success).toBe(false);
      expect(res.code).toBe('INTERNAL_ERROR');
      expect(res.error).toContain('0 registros creados y 1 fallidos');
      expect(m.payrollFindFirst).toHaveBeenCalledTimes(2);
      expect(error).toHaveBeenCalledWith('[PAYROLL] Generation failed:', 'UnknownError');
    } finally {
      error.mockRestore();
    }
  });
});
