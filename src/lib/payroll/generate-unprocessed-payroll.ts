import crypto from 'node:crypto';
import prisma from '@/lib/prisma';
import { calculateFullPayroll } from '@/services/PayrollService';
import { assertPayrollPeriodEligible } from './assert-payroll-period-eligible';

/**
 * Generate one legacy scheduled payroll from the exact unprocessed log set
 * observed inside the same serializable transaction as calculation and claim.
 */
export async function generateUnprocessedPayroll(interpreterId: number) {
  return prisma.$transaction(async tx => {
    const logs = await tx.productionLog.findMany({
      where: {
        interpreterId,
        status: { not: 'PROCESSED' },
        isSettled: false,
        payrollRecordId: null,
      },
      select: { id: true, date: true },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    if (logs.length === 0) return null;

    const periodStart = logs[0]!.date;
    const periodEnd = logs[logs.length - 1]!.date;
    const logIds = logs.map(log => log.id);
    await assertPayrollPeriodEligible(tx, interpreterId, periodStart, periodEnd);
    const calculation = await calculateFullPayroll(
      interpreterId, periodStart, periodEnd, tx, logIds,
    );
    const reconciliationHash = crypto
      .createHash('sha256')
      .update(`${interpreterId}-${periodStart.toISOString()}-${periodEnd.toISOString()}`)
      .digest('hex');
    const payroll = await tx.payrollRecord.create({
      data: {
        interpreterId,
        periodStart,
        periodEnd,
        totalMinutes: calculation.totalMinutes,
        verifiedMinutes: calculation.totalMinutes,
        grossTotal: calculation.grossTotal,
        qualityBonus: calculation.qualityBonus,
        incentivesTotal: calculation.incentivesTotal,
        penalidades: calculation.penalidades,
        transferDeduction: calculation.transferDeduction,
        netTotal: calculation.netTotal,
        status: 'PENDING',
        reconciliationHash,
      },
    });

    const claimed = await tx.productionLog.updateMany({
      where: {
        id: { in: logIds }, interpreterId, status: { not: 'PROCESSED' },
        isSettled: false, payrollRecordId: null,
      },
      data: { status: 'PROCESSED' },
    });
    if (claimed.count !== logIds.length) {
      throw new Error('Production logs changed while payroll was being generated');
    }
    return payroll;
  }, { isolationLevel: 'Serializable' });
}
