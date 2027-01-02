// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  interpreter: vi.fn(),
  production: vi.fn(),
  config: vi.fn(),
  qa: vi.fn(),
  payroll: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({
  default: {
    interpreter: { findUnique: m.interpreter },
    productionLog: { findMany: m.production },
    systemConfig: { findMany: m.config },
    qAScore: { findMany: m.qa },
    payrollRecord: { findUnique: m.payroll },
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
