import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  resolveCurrentIdentity: vi.fn(),
  interpreterFindUnique: vi.fn(),
  interpreterFindMany: vi.fn(),
  productionLogFindMany: vi.fn(),
  callSessionFindMany: vi.fn(),
}));

vi.mock('@/lib/identity/resolve-user', async () => {
  const actual = await vi.importActual<typeof import('@/lib/identity/resolve-user')>('@/lib/identity/resolve-user');
  return { ...actual, resolveCurrentIdentity: mocks.resolveCurrentIdentity };
});
vi.mock('@/lib/prisma', () => ({
  default: {
    interpreter: { findUnique: mocks.interpreterFindUnique, findMany: mocks.interpreterFindMany },
    productionLog: { findMany: mocks.productionLogFindMany },
    callSession: { findMany: mocks.callSessionFindMany },
  },
}));

import { getComplianceBoard, getInterpreterCommitment, getMonthlyProgress } from '../calendar';

const interpreter = {
  userId: 'user-a', profileId: 'profile-a', interpreterId: 41, candidateId: null,
  candidateHired: false, email: 'a@example.test', role: 'interpreter' as const,
  provider: 'supabase' as const, onboardingStatus: 'COMPLETED' as const,
  onboardingStep: 'complete' as const, onboardingVersion: 1, onboardingCompletedAt: null,
  roleplayState: 'NO_ROLEPLAY' as const, roleplaySessionId: null,
  eligibility: { canAccessDashboard: true, canStartRoleplay: false, needsOnboarding: false, needsRoleplay: false },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveCurrentIdentity.mockResolvedValue(interpreter);
});

describe('calendar server action authorization', () => {
  it.each([
    ['commitment', () => getInterpreterCommitment(42, '2026-12-28')],
    ['monthly progress', () => getMonthlyProgress(42)],
  ])('rejects cross-interpreter %s reads before querying data', async (_label, action) => {
    await expect(action()).rejects.toThrow(/not your resource/i);
    expect(mocks.resolveCurrentIdentity).toHaveBeenCalledOnce();
    expect(mocks.interpreterFindUnique).not.toHaveBeenCalled();
    expect(mocks.productionLogFindMany).not.toHaveBeenCalled();
  });

  it('rejects the global compliance board for an interpreter before querying data', async () => {
    await expect(getComplianceBoard(2026, 12)).rejects.toThrow(/insufficient permissions/i);
    expect(mocks.resolveCurrentIdentity).toHaveBeenCalledOnce();
    expect(mocks.interpreterFindMany).not.toHaveBeenCalled();
    expect(mocks.productionLogFindMany).not.toHaveBeenCalled();
    expect(mocks.callSessionFindMany).not.toHaveBeenCalled();
  });

  it('rejects anonymous interpreter reads before querying data', async () => {
    mocks.resolveCurrentIdentity.mockResolvedValue(null);
    await expect(getMonthlyProgress(41)).rejects.toThrow(/not authenticated/i);
    expect(mocks.interpreterFindUnique).not.toHaveBeenCalled();
    expect(mocks.productionLogFindMany).not.toHaveBeenCalled();
  });
});
