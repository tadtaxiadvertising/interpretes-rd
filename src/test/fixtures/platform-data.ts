import type { ResolvedIdentity } from '@/lib/identity/resolve-user';

/**
 * Synthetic fixtures shared by focused tests. They are plain objects: no database,
 * storage, network or production data is involved.
 */
export const FIXTURE_BASE_DATE = new Date('2026-11-30T12:00:00.000Z');

export type IdentityFixtureOverrides = Partial<ResolvedIdentity> & {
  /** Convenience alias for the canonical roleplaySessionId field. */
  sessionId?: string | null;
};

export function makeIdentity(
  overrides: IdentityFixtureOverrides = {},
): ResolvedIdentity {
  const { sessionId, eligibility, ...rest } = overrides;
  const role = rest.role ?? 'interpreter';
  const onboardingStatus = rest.onboardingStatus ?? 'COMPLETED';
  const roleplayState = rest.roleplayState ?? 'NO_ROLEPLAY';

  const base: ResolvedIdentity = {
    userId: 'auth-fixture-1',
    profileId: 'profile-fixture-1',
    interpreterId: 7,
    candidateId: null,
    candidateHired: false,
    email: 'fixture.interpreter@example.test',
    role,
    provider: 'authjs',
    onboardingStatus,
    onboardingStep: onboardingStatus === 'COMPLETED' ? 'complete' : 'legal',
    onboardingVersion: 1,
    onboardingCompletedAt:
      onboardingStatus === 'COMPLETED' ? FIXTURE_BASE_DATE : null,
    roleplayState,
    roleplaySessionId: null,
    eligibility: {
      canAccessDashboard:
        role === 'interpreter' &&
        onboardingStatus === 'COMPLETED' &&
        !['INVITED', 'STARTED', 'IN_PROGRESS'].includes(roleplayState),
      canStartRoleplay:
        role === 'interpreter' &&
        onboardingStatus === 'COMPLETED' &&
        roleplayState === 'NO_ROLEPLAY',
      needsOnboarding: role === 'interpreter' && onboardingStatus !== 'COMPLETED',
      needsRoleplay:
        role === 'interpreter' &&
        onboardingStatus === 'COMPLETED' &&
        roleplayState === 'NO_ROLEPLAY',
    },
  };

  return {
    ...base,
    ...rest,
    roleplaySessionId:
      sessionId !== undefined
        ? sessionId
        : (rest.roleplaySessionId ?? base.roleplaySessionId),
    eligibility: { ...base.eligibility, ...(eligibility ?? {}) },
  };
}

export function makeIdentityEntryCases(): Array<{
  name: string;
  identity: ResolvedIdentity;
  expected: string;
}> {
  return [
    {
      name: 'admin lands in admin regardless of onboarding',
      identity: makeIdentity({ role: 'admin', interpreterId: null }),
      expected: '/admin',
    },
    {
      name: 'interpreter without onboarding resumes it',
      identity: makeIdentity({
        onboardingStatus: 'IN_PROGRESS',
        roleplayState: 'INVITED',
        sessionId: 'sess-fixture-1',
      }),
      expected: '/onboarding?resume=true',
    },
    {
      name: 'interpreter with an active roleplay resumes the session',
      identity: makeIdentity({
        roleplayState: 'STARTED',
        sessionId: 'sess-fixture-2',
      }),
      expected: '/roleplays/sess-fixture-2',
    },
    {
      name: 'interpreter with a submitted roleplay returns to the dashboard',
      identity: makeIdentity({
        roleplayState: 'SUBMITTED',
        sessionId: 'sess-fixture-3',
      }),
      expected: '/dashboard',
    },
    {
      name: 'candidate always reaches the candidate portal',
      identity: makeIdentity({
        role: 'candidate',
        interpreterId: null,
        candidateId: 11,
        candidateHired: false,
        email: 'fixture.candidate@example.test',
        roleplayState: 'IN_PROGRESS',
        sessionId: 'sess-fixture-4',
      }),
      expected: '/candidate',
    },
  ];
}

export const QUEUE_STATUSES = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'EVALUATED',
  'PASSED',
  'FAILED',
] as const;

export type QueueStatus = (typeof QUEUE_STATUSES)[number];

export type QueueScenarioFixture = {
  id: string;
  order: number;
  responses: Array<{
    id: string;
    selfScore: number | null;
    durationSec: number | null;
  }>;
};

export type QueueSessionFixture = {
  id: string;
  createdAt: Date;
  submittedAt: Date | null;
  status: QueueStatus;
  interpreterId: number | null;
  recruitmentCandidateId: number | null;
  evaluatorId: string | null;
  reviewPriority: number;
  reviewStartedAt: Date | null;
  interpreter: {
    id: number;
    name: string;
    emailCorporativo: string;
    externalId: string | null;
  } | null;
  recruitmentCandidate: {
    id: number;
    name: string;
    email: string;
  } | null;
  access: Array<{ id: string; status: string }>;
  qaScore: {
    id: string;
    totalScore: number | null;
    criticalError: boolean | null;
    createdAt: Date;
  } | null;
  scenarios: QueueScenarioFixture[];
};

export type QueueEvaluatorFixture = { id: string; name: string; email: string };

export function makeQueueSession(
  overrides: Partial<QueueSessionFixture> = {},
): QueueSessionFixture {
  const base: QueueSessionFixture = {
    id: 'sess-fixture-interpreter-01',
    createdAt: new Date('2026-11-28T08:15:00.000Z'),
    submittedAt: new Date('2026-11-29T10:30:00.000Z'),
    status: 'SUBMITTED',
    interpreterId: 7,
    recruitmentCandidateId: null,
    evaluatorId: null,
    reviewPriority: 2,
    reviewStartedAt: null,
    interpreter: {
      id: 7,
      name: 'Ana Carlos',
      emailCorporativo: 'ana.carlos@fixture.test',
      externalId: 'EXT-1001',
    },
    recruitmentCandidate: null,
    access: [{ id: 'access-fixture-1', status: 'USED' }],
    qaScore: null,
    scenarios: [
      {
        id: 'scenario-fixture-1',
        order: 1,
        responses: [{ id: 'response-fixture-1', selfScore: 4, durationSec: 92 }],
      },
      {
        id: 'scenario-fixture-2',
        order: 2,
        responses: [],
      },
    ],
  };

  return { ...base, ...overrides };
}

export function makeQueueFixtures(): {
  sessions: QueueSessionFixture[];
  evaluators: QueueEvaluatorFixture[];
  stats: Array<{ status: QueueStatus; _count: number }>;
} {
  return {
    sessions: [
      makeQueueSession(),
      makeQueueSession({
        id: 'sess-fixture-candidate-02',
        createdAt: new Date('2026-11-27T16:00:00.000Z'),
        submittedAt: new Date('2026-11-28T14:45:00.000Z'),
        status: 'UNDER_REVIEW',
        interpreterId: null,
        recruitmentCandidateId: 11,
        evaluatorId: 'eval-fixture-2',
        reviewPriority: 0,
        reviewStartedAt: new Date('2026-11-29T09:00:00.000Z'),
        interpreter: null,
        recruitmentCandidate: {
          id: 11,
          name: 'Pedro Soto',
          email: 'pedro.soto@fixture.test',
        },
        access: [{ id: 'access-fixture-2', status: 'USED' }],
        scenarios: [
          {
            id: 'scenario-fixture-3',
            order: 1,
            responses: [],
          },
        ],
      }),
      makeQueueSession({
        id: 'sess-fixture-interpreter-03',
        createdAt: new Date('2026-11-20T11:00:00.000Z'),
        submittedAt: new Date('2026-11-21T11:30:00.000Z'),
        status: 'PASSED',
        evaluatorId: 'eval-fixture-1',
        reviewPriority: 0,
        reviewStartedAt: new Date('2026-11-22T08:00:00.000Z'),
        qaScore: {
          id: 'qa-fixture-1',
          totalScore: 18,
          criticalError: false,
          createdAt: new Date('2026-11-22T09:00:00.000Z'),
        },
        scenarios: [
          {
            id: 'scenario-fixture-4',
            order: 1,
            responses: [{ id: 'response-fixture-2', selfScore: 5, durationSec: 74 }],
          },
        ],
      }),
    ],
    evaluators: [
      { id: 'eval-fixture-1', name: 'Evaluadora Uno', email: 'eval1@fixture.test' },
      { id: 'eval-fixture-2', name: 'Evaluador Dos', email: 'eval2@fixture.test' },
    ],
    stats: [
      { status: 'SUBMITTED', _count: 1 },
      { status: 'UNDER_REVIEW', _count: 1 },
      { status: 'PASSED', _count: 1 },
    ],
  };
}

export function makeLandingStats() {
  return { interpreters: 1234, accountsWorked: 567 };
}
