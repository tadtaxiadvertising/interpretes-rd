import { describe, expect, it } from 'vitest';
import { recruitmentCohortWindow, summarizeRecruitmentCohort } from './cohort-metrics';

describe('recruitment cohort metrics', () => {
  it('partitions the same cohort without counting terminal outcomes as active', () => {
    expect(summarizeRecruitmentCohort([
      { status: 'APPLIED', _count: { _all: 10 } },
      { status: 'ROLEPLAY_REVIEW', _count: { _all: 4 } },
      { status: 'HIRING', _count: { _all: 1 } },
      { status: 'HIRED', _count: { _all: 5 } },
      { status: 'REJECTED', _count: { _all: 2 } },
      { status: 'WITHDRAWN', _count: { _all: 2 } },
      { status: 'EXPIRED', _count: { _all: 1 } },
    ])).toEqual({ total: 25, active: 15, hired: 5, closed: 5, hiredRate: 0.2 });
  });

  it('does not fabricate a conversion rate for an empty cohort', () => {
    expect(summarizeRecruitmentCohort([])).toEqual({
      total: 0, active: 0, hired: 0, closed: 0, hiredRate: null,
    });
  });

  it('defines a rolling 30-day period independent of server timezone', () => {
    const now = new Date('2026-12-14T14:00:00.000Z');
    expect(recruitmentCohortWindow(now)).toEqual({
      gte: new Date('2026-11-14T14:00:00.000Z'), lte: now,
    });
  });
});
