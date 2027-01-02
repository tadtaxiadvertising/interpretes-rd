// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  interpreter: vi.fn(),
  production: vi.fn(),
  config: vi.fn(),
  qa: vi.fn(),
  payroll: vi.fn(),
  previousPayroll: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({
  default: {
    interpreter: { findUnique: m.interpreter },
    productionLog: { findMany: m.production },
    systemConfig: { findMany: m.config },
    qAScore: { findMany: m.qa },
    payrollRecord: { findUnique: m.payroll, findMany: m.previousPayroll },
  },
}));

import { calculateFullPayroll, recalculateWithVerifiedMinutes } from './PayrollService';

describe('payroll incentive eligibility uses unrounded hours', () => {
  const start = new Date('2026-12-02T00:00:00Z');
  const end = new Date('2026-12-15T00:00:00Z');

  beforeEach(() => {
    vi.resetAllMocks();
    m.interpreter.mockResolvedValue({
      id: 7, name: 'Synthetic Interpreter', tariffPerMinute: '2.00',
      monthlyGoal: 0, metodoPago: 'Bank Transfer',
    });
    m.payroll.mockResolvedValue({
      interpreter: { tariffPerMinute: '2.00', metodoPago: 'Bank Transfer' },
      qualityBonus: '0', penalidades: '0',
    });
    m.qa.mockResolvedValue([]);
    m.previousPayroll.mockResolvedValue([]);
  });

  const cases = [
    { label: 'rounding up must not grant a bonus early', minutes: 1, threshold: '0.02', displayedHours: 0.02, bonus: 0 },
    { label: 'rounding down must not withhold an earned bonus', minutes: 2, threshold: '0.033', displayedHours: 0.03, bonus: 25 },
    { label: 'exact fractional-hour boundary qualifies', minutes: 6030, threshold: '100.5', displayedHours: 100.5, bonus: 25 },
    { label: 'one minute below a fractional boundary does not qualify', minutes: 6029, threshold: '100.5', displayedHours: 100.48, bonus: 0 },
    { label: 'an explicitly zero threshold remains valid', minutes: 0, threshold: '0', displayedHours: 0, bonus: 25 },
  ];

  it.each(cases)('$label in the initial calculation', async ({ minutes, threshold, displayedHours, bonus }) => {
    m.production.mockResolvedValue([{ interpretedMinutes: minutes, verifiedMinutes: null }]);
    m.config.mockResolvedValue([
      { key: 'tier8_hours', value: threshold }, { key: 'tier8_bonus', value: '25' },
    ]);
    const result = await calculateFullPayroll(7, start, end);
    expect(result).toMatchObject({
      totalMinutes: minutes,
      totalHours: displayedHours,
      grossTotal: minutes * 2,
      incentivesTotal: bonus,
      matchedTier: bonus ? 'tier8' : null,
      qualityBonus: 0,
      penalidades: 0,
      transferDeduction: 0,
      netTotal: minutes * 2 + bonus,
    });
  });

  it.each(cases)('$label during verified-minute recalculation', async ({ minutes, threshold, bonus }) => {
    m.config.mockResolvedValue([
      { key: 'tier8_hours', value: threshold }, { key: 'tier8_bonus', value: '25' },
    ]);
    expect(await recalculateWithVerifiedMinutes('synthetic-payroll', minutes)).toEqual({
      grossTotal: minutes * 2,
      incentivesTotal: bonus,
      transferDeduction: 0,
      netTotal: minutes * 2 + bonus,
    });
  });

  it.each([
    { tariff: '0.70', expectedFee: 0.04, expectedNet: 0.66 },
    { tariff: '2.90', expectedFee: 0.15, expectedNet: 2.75 },
    { tariff: '20.70', expectedFee: 1.04, expectedNet: 19.66 },
    { tariff: '0.69', expectedFee: 0.03, expectedNet: 0.66 },
  ])('rounds PayPal fees in decimal arithmetic for tariff $tariff', async ({ tariff, expectedFee, expectedNet }) => {
    m.interpreter.mockResolvedValue({
      id: 7, name: 'Synthetic Interpreter', tariffPerMinute: tariff,
      monthlyGoal: 0, metodoPago: 'PayPal',
    });
    m.payroll.mockResolvedValue({
      interpreter: { tariffPerMinute: tariff, metodoPago: 'PayPal' },
      qualityBonus: '0', penalidades: '0',
    });
    m.production.mockResolvedValue([{ interpretedMinutes: 1, verifiedMinutes: null }]);
    m.config.mockResolvedValue([]);
    expect(await calculateFullPayroll(7, start, end)).toMatchObject({
      grossTotal: Number(tariff), transferDeduction: expectedFee, netTotal: expectedNet,
    });
    expect(await recalculateWithVerifiedMinutes('synthetic-payroll', 1)).toMatchObject({
      grossTotal: Number(tariff), transferDeduction: expectedFee, netTotal: expectedNet,
    });
  });

  it('rounds the QA bonus at a half-cent without changing the five-percent rule', async () => {
    m.interpreter.mockResolvedValue({
      id: 7, name: 'Synthetic Interpreter', tariffPerMinute: '0.70',
      monthlyGoal: 0, metodoPago: 'Bank Transfer',
    });
    m.production.mockResolvedValue([{ interpretedMinutes: 1, verifiedMinutes: null }]);
    m.config.mockResolvedValue([]);
    m.qa.mockResolvedValue([{ totalScore: '95', criticalError: false }]);
    expect(await calculateFullPayroll(7, start, end)).toMatchObject({
      grossTotal: 0.70, qualityBonus: 0.04, transferDeduction: 0, netTotal: 0.74,
    });
  });

  it('keeps the ten-percent critical error deduction and rounds a half-cent upward', async () => {
    m.interpreter.mockResolvedValue({
      id: 7, name: 'Synthetic Interpreter', tariffPerMinute: '0.35',
      monthlyGoal: 0, metodoPago: 'Bank Transfer',
    });
    m.production.mockResolvedValue([{ interpretedMinutes: 1, verifiedMinutes: null }]);
    m.config.mockResolvedValue([]);
    m.qa.mockResolvedValue([{ totalScore: '100', criticalError: true }]);
    expect(await calculateFullPayroll(7, start, end)).toMatchObject({
      grossTotal: 0.35, qualityBonus: 0, penalidades: 0.04, netTotal: 0.31,
    });
  });

  it('preserves the existing Q1 penalty rate of 50 per hour', async () => {
    m.interpreter.mockResolvedValue({
      id: 7, name: 'Synthetic Interpreter', tariffPerMinute: '2.00',
      monthlyGoal: 100, metodoPago: 'Bank Transfer',
    });
    m.production.mockResolvedValue([{ interpretedMinutes: 1, verifiedMinutes: null }]);
    m.config.mockResolvedValue([]);
    expect(await calculateFullPayroll(7, start, end)).toMatchObject({
      grossTotal: 2, penalidades: 0.83, netTotal: 1.17,
    });
  });

  it('keeps the existing nonnegative net clamp', async () => {
    m.payroll.mockResolvedValue({
      interpreter: { tariffPerMinute: '0.70', metodoPago: 'PayPal' },
      qualityBonus: '0', penalidades: '1.00',
    });
    m.config.mockResolvedValue([]);
    expect(await recalculateWithVerifiedMinutes('synthetic-payroll', 1)).toEqual({
      grossTotal: 0.70, incentivesTotal: 0, transferDeduction: 0.04, netTotal: 0,
    });
  });

  it.each([
    { day: '2026-12-01', expectedQ1: true },
    { day: '2026-12-15', expectedQ1: true },
    { day: '2026-12-16', expectedQ1: false },
    { day: '2026-12-31', expectedQ1: false },
    { day: '2027-01-01', expectedQ1: true },
    { day: '2027-01-16', expectedQ1: false },
    { day: '2028-02-29', expectedQ1: false },
  ])('classifies UTC calendar date $day without local date getters', async ({ day, expectedQ1 }) => {
    const calendarStart = new Date(day + 'T00:00:00.000Z');
    const localDay = vi.spyOn(calendarStart, 'getDate').mockImplementation(() => {
      throw new Error('Local calendar getter used for date-only payroll');
    });
    const localMonth = vi.spyOn(calendarStart, 'getMonth').mockImplementation(() => {
      throw new Error('Local month getter used for date-only payroll');
    });
    const localYear = vi.spyOn(calendarStart, 'getFullYear').mockImplementation(() => {
      throw new Error('Local year getter used for date-only payroll');
    });
    try {
      m.interpreter.mockResolvedValue({
        id: 7, name: 'Synthetic Interpreter', tariffPerMinute: '2.00',
        monthlyGoal: 100, metodoPago: 'Bank Transfer',
      });
      m.production.mockResolvedValue([{ interpretedMinutes: 60, verifiedMinutes: null }]);
      m.config.mockResolvedValue([]);
      m.previousPayroll.mockResolvedValue([{ totalMinutes: 40 }]);
      const result = await calculateFullPayroll(7, calendarStart, new Date(calendarStart));
      if (expectedQ1) {
        expect(m.previousPayroll).not.toHaveBeenCalled();
        expect(result).toMatchObject({ incentivesTotal: 0, penalidades: 0, netTotal: 120 });
      } else {
        expect(m.previousPayroll).toHaveBeenCalledExactlyOnceWith({
          where: {
            interpreterId: 7,
            periodStart: { gte: new Date(day.slice(0, 7) + '-01T00:00:00.000Z') },
            periodEnd: { lte: new Date(day.slice(0, 7) + '-15T00:00:00.000Z') },
          },
          select: { totalMinutes: true },
          take: 2,
        });
        expect(result).toMatchObject({ incentivesTotal: 33.33, penalidades: 0, netTotal: 153.33 });
      }
      expect(localDay).not.toHaveBeenCalled();
      expect(localMonth).not.toHaveBeenCalled();
      expect(localYear).not.toHaveBeenCalled();
    } finally {
      localDay.mockRestore();
      localMonth.mockRestore();
      localYear.mockRestore();
    }
  });

  const secondHalf = new Date('2026-12-16T00:00:00.000Z');

  function prepareSecondHalf(previous: { totalMinutes: number }[]) {
    m.interpreter.mockResolvedValue({
      id: 7, name: 'Synthetic Interpreter', tariffPerMinute: '2.00',
      monthlyGoal: 100, metodoPago: 'Bank Transfer',
    });
    m.production.mockResolvedValue([{ interpretedMinutes: 60, verifiedMinutes: null }]);
    m.config.mockResolvedValue([]);
    m.previousPayroll.mockResolvedValue(previous);
  }

  it.each([
    [[{ totalMinutes: 40 }, { totalMinutes: 80 }]],
    [[{ totalMinutes: 80 }, { totalMinutes: 40 }]],
    [[{ totalMinutes: 40 }, { totalMinutes: 40 }]],
    [[{ totalMinutes: 0 }, { totalMinutes: 0 }]],
  ])('rejects ambiguous prior payrolls without choosing or summing: %j', async (previous) => {
    prepareSecondHalf(previous);
    await expect(calculateFullPayroll(7, secondHalf, secondHalf))
      .rejects.toThrow('Multiple first-half payroll records require administrative review');
    expect(m.previousPayroll).toHaveBeenCalledWith(expect.objectContaining({ take: 2 }));
  });

  it.each([-1, NaN, Infinity, 1.5])('rejects invalid historical total minutes %s', async (totalMinutes) => {
    prepareSecondHalf([{ totalMinutes }]);
    await expect(calculateFullPayroll(7, secondHalf, secondHalf))
      .rejects.toThrow('Invalid first-half payroll minutes');
  });

  it.each([{ previous: [] }, { previous: [{ totalMinutes: 0 }] }])('preserves the existing no/zero prior minutes rule: $previous', async ({ previous }) => {
    prepareSecondHalf(previous);
    expect(await calculateFullPayroll(7, secondHalf, secondHalf)).toMatchObject({
      totalMinutes: 60, incentivesTotal: 0, penalidades: 50, netTotal: 70,
    });
  });

  it.each([
    { first: '2026-12-02', last: '2026-12-15', next: '2026-12-16' },
    { first: '2026-12-31', last: '2026-12-31', next: '2027-01-01' },
    { first: '2028-02-29', last: '2028-02-29', next: '2028-03-01' },
  ])('queries QA using complete Santo Domingo calendar days $first to $last', async ({ first, last, next }) => {
    m.production.mockResolvedValue([{ interpretedMinutes: 60, verifiedMinutes: null }]);
    m.config.mockResolvedValue([]);
    const firstInstant = new Date(first + 'T04:00:00.000Z');
    const nextInstant = new Date(next + 'T04:00:00.000Z');
    const rows = [
      { auditDate: new Date(firstInstant.getTime() - 1), totalScore: '0', criticalError: true },
      { auditDate: firstInstant, totalScore: '100', criticalError: false },
      { auditDate: new Date(nextInstant.getTime() - 1), totalScore: '100', criticalError: false },
      { auditDate: nextInstant, totalScore: '0', criticalError: true },
    ];
    m.qa.mockImplementation(async ({ where }: { where: { auditDate: { gte: Date; lt: Date } } }) =>
      rows.filter(row => row.auditDate >= where.auditDate.gte && row.auditDate < where.auditDate.lt));
    const result = await calculateFullPayroll(7, new Date(first), new Date(last));
    expect(m.qa).toHaveBeenCalledExactlyOnceWith({
      where: { interpreterId: 7, auditDate: { gte: firstInstant, lt: nextInstant } },
      select: { totalScore: true, criticalError: true },
    });
    expect(result).toMatchObject({ qualityBonus: 6, penalidades: 0 });
  });

  it('includes critical QA errors on the local last day, but not the following day', async () => {
    m.production.mockResolvedValue([{ interpretedMinutes: 60, verifiedMinutes: null }]);
    m.config.mockResolvedValue([]);
    const rows = [
      { auditDate: new Date('2026-12-16T03:59:59.999Z'), totalScore: '100', criticalError: true },
      { auditDate: new Date('2026-12-16T04:00:00.000Z'), totalScore: '100', criticalError: true },
    ];
    m.qa.mockImplementation(async ({ where }: { where: { auditDate: { gte: Date; lt: Date } } }) =>
      rows.filter(row => row.auditDate >= where.auditDate.gte && row.auditDate < where.auditDate.lt));
    expect(await calculateFullPayroll(7, start, end)).toMatchObject({
      grossTotal: 120, qualityBonus: 0, penalidades: 12, netTotal: 108,
    });
  });

  it.each([
    { first: new Date('invalid'), last: end },
    { first: start, last: new Date('invalid') },
    { first: end, last: start },
  ])('rejects invalid QA calendar boundaries before financial reads', async ({ first, last }) => {
    await expect(calculateFullPayroll(7, first, last)).rejects.toThrow('Invalid payroll calendar period');
    expect(m.interpreter).not.toHaveBeenCalled();
    expect(m.production).not.toHaveBeenCalled();
    expect(m.qa).not.toHaveBeenCalled();
  });

  it('uses verified zero rather than reverting to imported minutes', async () => {
    m.production.mockResolvedValue([{ interpretedMinutes: 600, verifiedMinutes: 0 }]);
    m.config.mockResolvedValue([
      { key: 'tier1_hours', value: '0.01' }, { key: 'tier1_bonus', value: '25' },
    ]);
    expect(await calculateFullPayroll(7, start, end)).toMatchObject({
      totalMinutes: 0, totalHours: 0, grossTotal: 0, incentivesTotal: 0, matchedTier: null, netTotal: 0,
    });
  });
});
