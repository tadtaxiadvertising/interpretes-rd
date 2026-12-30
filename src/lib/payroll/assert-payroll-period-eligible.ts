import type { Prisma } from '@prisma/client';

/**
 * A new payroll must not duplicate production already linked or settled, and
 * must not add a second record over an inclusive calendar period.
 * Existing historical rows are left untouched for administrative review.
 */
export async function assertPayrollPeriodEligible(
  tx: Prisma.TransactionClient,
  interpreterId: number,
  periodStart: Date,
  periodEnd: Date,
): Promise<void> {
  const lockedProduction = await tx.productionLog.findFirst({
    where: {
      interpreterId,
      date: { gte: periodStart, lte: periodEnd },
      OR: [{ payrollRecordId: { not: null } }, { isSettled: true }],
    },
    select: { id: true },
  });
  if (lockedProduction) {
    throw new Error('Payroll period contains linked or settled production requiring review');
  }

  const overlappingPending = await tx.payrollRecord.findFirst({
    where: {
      interpreterId,
      periodStart: { lte: periodEnd },
      periodEnd: { gte: periodStart },
    },
    select: { id: true },
  });
  if (overlappingPending) {
    throw new Error('Overlapping payroll period requires administrative review');
  }
}
