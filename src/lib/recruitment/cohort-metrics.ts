import type { RecruitmentApplicationStatus } from '@/lib/prisma-types';
import { isRejected } from './status-display';

export type StatusCount = { status: RecruitmentApplicationStatus; _count: { _all: number } };

export function summarizeRecruitmentCohort(rows: readonly StatusCount[]) {
  let total = 0;
  let hired = 0;
  let closed = 0;
  for (const row of rows) {
    const count = row._count._all;
    total += count;
    if (row.status === 'HIRED') hired += count;
    else if (isRejected(row.status)) closed += count;
  }
  const active = total - hired - closed;
  return { total, hired, closed, active, hiredRate: total === 0 ? null : hired / total };
}

export function recruitmentCohortWindow(now: Date) {
  return { gte: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000), lte: now };
}
