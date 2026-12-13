import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const m = vi.hoisted(() => ({
  actor: null as any,
  session: null as any,
  sessionFindUnique: vi.fn(),
  openingQuery: vi.fn(),
  openingWrite: vi.fn(),
  sessionUpdate: vi.fn(),
  sessionUpdateMany: vi.fn(),
  qaCreate: vi.fn(),
  candidateUpdate: vi.fn(),
  appFindUnique: vi.fn(),
  appUpdateMany: vi.fn(),
  eventCreate: vi.fn(),
  rateLimit: vi.fn(),
  notifyRoleplayEvaluation: vi.fn(),
  notifyRecruitmentAdmins: vi.fn(),
  notifyCandidateMilestone: vi.fn(),
  transactionCommit: vi.fn(),
  transactionRollback: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

vi.mock('@/lib/security/rate-limit', () => ({
  rateLimit: m.rateLimit,
  RATE_LIMITS: { evaluationSubmit: { maxRequests: 3, windowMs: 60_000, keyPrefix: 'eval' } },
}));

vi.mock('@/lib/auth/actions', () => ({
  validateAction: async () =>
    m.actor ? { user: m.actor, profile: m.actor } : { error: 'Not authorized', code: 'UNAUTHORIZED' },
}));

vi.mock('@/lib/prisma', () => ({
  default: {
    recruitmentApplication: { findUnique: m.appFindUnique },
    recruitmentEvent: { create: m.eventCreate },
    interpreter: { findUnique: async () => null },
    userProfile: { findUnique: async () => null },
    $transaction: async (cb: any) => {
      try {
        const result = await cb({
        $queryRaw: m.openingQuery,
        $executeRaw: m.openingWrite,
        roleplaySession: {
          findUnique: m.sessionFindUnique,
          update: m.sessionUpdate,
          updateMany: m.sessionUpdateMany,
        },
        qAScore: { create: m.qaCreate },
        recruitmentCandidate: { update: m.candidateUpdate },
        recruitmentApplication: {
          findUnique: m.appFindUnique,
          updateMany: m.appUpdateMany,
        },
        recruitmentEvent: { create: m.eventCreate },
        });
        m.transactionCommit();
        return result;
      } catch (error) {
        m.transactionRollback();
        throw error;
      }
    },
  },
}));

vi.mock('@/lib/roleplay', () => ({
  createSignedUploadUrl: vi.fn(),
  getBaseAudioPath: vi.fn(),
  getResponseAudioPath: vi.fn(),
  confirmUpload: vi.fn(),
  validateAudioFile: vi.fn(),
}));

vi.mock('@/lib/notifications/notify-roleplay', () => ({ notifyRoleplayEvaluation: m.notifyRoleplayEvaluation }));
vi.mock('@/lib/notifications/notify-recruitment', () => ({ notifyRecruitmentAdmins: m.notifyRecruitmentAdmins }));
vi.mock('@/lib/notifications/notify-candidate', () => ({ notifyCandidateMilestone: m.notifyCandidateMilestone }));

import { evaluateRoleplay } from '@/app/actions/roleplay';

const ADMIN = {
  userId: 'admin-1',
  email: 'admin@example.com',
  role: 'admin',
  interpreterId: null,
  profileId: 'p-9',
};

function makeForm(overrides: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set('sessionId', 'sess-1');
  // Dimension scores are 0..10 (canonical scale).
  fd.set('protocolScore', '8');
  fd.set('interpretationScore', '8.5');
  fd.set('languageScore', '9');
  fd.set('serviceScore', '8');
  fd.set('technicalScore', '8.5');
  for (const [key, value] of Object.entries(overrides)) fd.set(key, value);
  return fd;
}

describe('evaluateRoleplay (claim, scoring, application pipeline advancement)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.rateLimit.mockReturnValue({ success: true, remaining: 2, resetAt: Date.now() + 60_000 });
    m.actor = ADMIN;
    m.notifyRoleplayEvaluation.mockResolvedValue(undefined);
    m.notifyRecruitmentAdmins.mockResolvedValue(undefined);
    m.notifyCandidateMilestone.mockResolvedValue(undefined);
    m.session = {
      id: 'sess-1',
      qaScoreId: null,
      recordedAudioUrl: 'https://x/response.webm',
      recruitmentCandidateId: 5,
      interpreterId: null,
      status: 'SUBMITTED',
      scenarios: [{
        responses: [{
          sourceAudioUrl: 'https://x/response.webm',
          selfScore: { protocol: 8, interpretation: 8, language: 8, service: 8, technical: 8 },
        }],
      }],
    };
    m.sessionFindUnique.mockImplementation(async () => m.session);
    m.sessionUpdate.mockResolvedValue({ id: 'sess-1' });
    m.sessionUpdateMany.mockResolvedValue({ count: 1 });
    m.qaCreate.mockResolvedValue({ id: 'qa-1', totalScore: 83.75 });
    m.candidateUpdate.mockResolvedValue({ id: 5 });
    m.appFindUnique.mockResolvedValue({ id: 'app-5', status: 'ROLEPLAY_REVIEW', version: 6 });
    m.appUpdateMany.mockResolvedValue({ count: 1 });
    m.eventCreate.mockResolvedValue({ id: 'evt-1' });
  });

  afterEach(() => vi.unstubAllEnvs());

  const openingEvidence = { required: true, sourceAudioPath: 'openings/sess-1/123e4567-e89b-42d3-a456-426614174000.webm',
    durationSec: 42, confirmedAt: new Date() };
  const openingFields = { opening_englishIntro: 'yes', opening_spanishIntro: 'no', opening_professionalRole: 'yes',
    opening_consecutiveGuidance: 'yes', opening_clarity: 'yes', opening_notes: 'Review note' };

  it('requires explicit results for all opening criteria before claiming QA', async () => {
    vi.stubEnv('ROLEPLAY_BILINGUAL_OPENING_API_ENABLED', 'true');
    m.openingQuery.mockResolvedValue([openingEvidence]);
    expect(await evaluateRoleplay(null, makeForm())).toMatchObject({ success: false, code: 'INVALID_STATE' });
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.openingWrite).not.toHaveBeenCalled();
  });

  it('persists the opening rubric separately without altering the overall score', async () => {
    vi.stubEnv('ROLEPLAY_BILINGUAL_OPENING_API_ENABLED', 'true');
    m.openingQuery.mockResolvedValue([openingEvidence]);
    m.openingWrite.mockResolvedValue(1);
    expect(await evaluateRoleplay(null, makeForm(openingFields))).toMatchObject({ success: true });
    expect(m.openingWrite.mock.calls[0].slice(1)).toEqual(['sess-1', 'admin-1', true, false, true, true, true, 'Review note']);
    expect(m.qaCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ totalScore: 83.75 }) }));
  });

  it('does not persist the opening rubric if another evaluator wins the claim', async () => {
    vi.stubEnv('ROLEPLAY_BILINGUAL_OPENING_API_ENABLED', 'true');
    m.openingQuery.mockResolvedValue([openingEvidence]);
    m.sessionUpdateMany.mockResolvedValueOnce({ count: 0 });
    expect(await evaluateRoleplay(null, makeForm(openingFields))).toMatchObject({ success: false, code: 'CONFLICT' });
    expect(m.openingWrite).not.toHaveBeenCalled();
    expect(m.qaCreate).not.toHaveBeenCalled();
  });

  it('does not let QA claim a legacy submitted session until all assessments are completed', async () => {
    m.session = {
      ...m.session,
      scenarios: [{
        responses: [{
          sourceAudioUrl: 'https://x/response.webm',
          selfScore: { fluency: 8 },
        }],
      }],
    };

    const result = await evaluateRoleplay(null, makeForm());

    expect(result.success).toBe(false);
    expect(result.error).toBe('Complete every recording and self-assessment before evaluating');
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.qaCreate).not.toHaveBeenCalled();
    expect(m.candidateUpdate).not.toHaveBeenCalled();
  });

  it('rejects QA claim if any scenario is missing its recording', async () => {
    m.session = {
      ...m.session,
      scenarios: [{
        responses: [{ sourceAudioUrl: null, selfScore: { protocol: 8, interpretation: 8, language: 8, service: 8, technical: 8 } }],
      }],
    };
    const result = await evaluateRoleplay(null, makeForm());

    expect(result.success).toBe(false);
    expect(result.error).toBe('No response submitted yet');
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.qaCreate).not.toHaveBeenCalled();
  });

  it('allows QA to claim a complete confirmed path-only recording without a legacy session URL', async () => {
    m.session = {
      ...m.session,
      recordedAudioUrl: null,
      scenarios: [{
        responses: [{
          sourceAudioUrl: null,
          sourceAudioPath: 'responses/sess-1/scenario-1/recording.webm',
          processedAudioPath: null,
          selfScore: { protocol: 8, interpretation: 8, language: 8, service: 8, technical: 8 },
        }],
      }],
    };

    const result = await evaluateRoleplay(null, makeForm());
    expect(result.success).toBe(true);
    expect(m.sessionUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'sess-1', status: 'SUBMITTED', evaluatorId: null },
    }));
    expect(m.qaCreate).toHaveBeenCalled();
  });

  it('claims the session atomically (SUBMITTED + evaluatorId NULL -> UNDER_REVIEW)', async () => {
    const res = await evaluateRoleplay(null, makeForm());

    expect(res.success).toBe(true);
    expect(m.sessionUpdateMany).toHaveBeenCalledTimes(1);
    expect(m.sessionUpdateMany.mock.calls[0][0]).toEqual({
      where: {
        id: 'sess-1',
        status: 'SUBMITTED',
        evaluatorId: null,
      },
      data: expect.objectContaining({
        evaluatorId: 'admin-1',
        status: 'UNDER_REVIEW',
      }),
    });
  });

  it('persists the canonical weighted total and dimension scores on QAScore', async () => {
    const res = await evaluateRoleplay(null, makeForm());

    expect(res.success).toBe(true);
    // 8*0.35 + 8.5*0.40 + 9*0.15 + 8*0.05 + 8.5*0.05 = 8.375 -> 83.75
    expect(m.qaCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          protocolScore: 8,
          interpretationScore: 8.5,
          languageScore: 9,
          serviceScore: 8,
          technicalScore: 8.5,
          totalScore: 83.75,
          criticalError: false,
        }),
      })
    );
  });

  it('fails the claim when another evaluator won (no QAScore created)', async () => {
    m.sessionUpdateMany.mockResolvedValue({ count: 0 });

    const res = await evaluateRoleplay(null, makeForm());

    expect(res.success).toBe(false);
    expect(m.qaCreate).not.toHaveBeenCalled();
    expect(m.appFindUnique).not.toHaveBeenCalled();
  });

  it('rejects a session that was already evaluated without touching the application', async () => {
    m.session = { ...m.session, qaScoreId: 'qa-existing' };

    const res = await evaluateRoleplay(null, makeForm());

    expect(res.success).toBe(false);
    expect(res.error).toBe('Session already evaluated');
    expect(res.code).toBe('CONFLICT');
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.appFindUnique).not.toHaveBeenCalled();
  });

  it('advances a passing candidate application to INTERVIEW_PENDING', async () => {
    const res = await evaluateRoleplay(null, makeForm());

    expect(res.success).toBe(true);
    expect(m.candidateUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { resultRoleplay: 84 } })
    );
    expect(m.appFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { candidateId: 5 } })
    );
    expect(m.appUpdateMany).toHaveBeenCalledTimes(1);
    expect(m.appUpdateMany.mock.calls[0][0]).toEqual({
      where: {
        id: 'app-5',
        status: 'ROLEPLAY_REVIEW',
        version: 6,
      },
      data: expect.objectContaining({
        status: 'INTERVIEW_PENDING',
        currentStep: 'INTERVIEW',
        lastActorId: 'admin-1',
      }),
    });
    expect(m.eventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          applicationId: 'app-5',
          eventType: 'ROLEPLAY_PASSED',
          fromStatus: 'ROLEPLAY_REVIEW',
          toStatus: 'INTERVIEW_PENDING',
          actorType: 'admin',
        }),
      })
    );
  });

  it('does not advance the application on a critical error (rejection stays an admin decision)', async () => {
    const res = await evaluateRoleplay(null, makeForm({ criticalError: 'on' }));

    expect(res.success).toBe(true);
    expect(m.candidateUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { resultRoleplay: 0 } })
    );
    expect(m.appFindUnique).not.toHaveBeenCalled();
    expect(m.appUpdateMany).not.toHaveBeenCalled();
  });

  it('does not advance the application when the score is below the pass threshold', async () => {
    const res = await evaluateRoleplay(
      null,
      makeForm({
        protocolScore: '5',
        interpretationScore: '5',
        languageScore: '5',
        serviceScore: '5',
        technicalScore: '5',
      })
    );

    expect(res.success).toBe(true);
    // 5.0 -> 50.0, below the 70 pass threshold.
    expect(m.qaCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ totalScore: 50 }),
      })
    );
    expect(m.appFindUnique).not.toHaveBeenCalled();
    expect(m.appUpdateMany).not.toHaveBeenCalled();
  });

  it('never advances an application for interpreter-only sessions', async () => {
    m.session = { ...m.session, recruitmentCandidateId: null, interpreterId: 7 };

    const res = await evaluateRoleplay(null, makeForm());

    expect(res.success).toBe(true);
    expect(m.appFindUnique).not.toHaveBeenCalled();
    expect(m.appUpdateMany).not.toHaveBeenCalled();
  });

  it('aborts the entire QA transaction on an optimistic recruitment conflict', async () => {
    m.appUpdateMany.mockResolvedValue({ count: 0 });

    const res = await evaluateRoleplay(null, makeForm());

    expect(res).toMatchObject({ success: false, code: 'CONFLICT' });
    expect(m.appUpdateMany).toHaveBeenCalledTimes(1);
    expect(m.eventCreate).not.toHaveBeenCalled();
    expect(m.transactionCommit).not.toHaveBeenCalled();
    expect(m.transactionRollback).toHaveBeenCalledTimes(1);
    expect(m.notifyRecruitmentAdmins).not.toHaveBeenCalled();
    expect(m.notifyCandidateMilestone).not.toHaveBeenCalled();
    expect(m.notifyRoleplayEvaluation).not.toHaveBeenCalled();
  });

  it('commits QA and the interview event once, then notifies using the committed version', async () => {
    const res = await evaluateRoleplay(null, makeForm());
    expect(res).toMatchObject({ success: true, data: { qaScoreId: 'qa-1', totalScore: 83.75 } });
    expect(m.transactionCommit).toHaveBeenCalledTimes(1);
    expect(m.eventCreate.mock.invocationCallOrder[0]).toBeLessThan(m.transactionCommit.mock.invocationCallOrder[0]);
    expect(m.transactionCommit.mock.invocationCallOrder[0]).toBeLessThan(m.notifyRecruitmentAdmins.mock.invocationCallOrder[0]);
    expect(m.transactionCommit.mock.invocationCallOrder[0]).toBeLessThan(m.notifyCandidateMilestone.mock.invocationCallOrder[0]);
    expect(m.notifyRecruitmentAdmins).toHaveBeenCalledExactlyOnceWith({ kind: 'interview-pending', applicationId: 'app-5', version: 7 });
    expect(m.notifyCandidateMilestone).toHaveBeenCalledExactlyOnceWith({ applicationId: 'app-5', status: 'INTERVIEW_PENDING', version: 7 });
  });

  it('aborts QA when inserting the recruitment event fails, without notifications', async () => {
    m.eventCreate.mockRejectedValueOnce(new Error('Synthetic event failure'));
    const res = await evaluateRoleplay(null, makeForm());
    expect(res).toMatchObject({ success: false, code: 'INTERNAL_ERROR' });
    expect(m.transactionCommit).not.toHaveBeenCalled();
    expect(m.transactionRollback).toHaveBeenCalledTimes(1);
    expect(m.notifyRecruitmentAdmins).not.toHaveBeenCalled();
    expect(m.notifyCandidateMilestone).not.toHaveBeenCalled();
    expect(m.notifyRoleplayEvaluation).not.toHaveBeenCalled();
  });

  it.each([null, { id: 'app-5', status: 'REJECTED', version: 6 },
    { id: 'app-5', status: 'ROLEPLAY_PENDING', version: 6 },
    { id: 'app-5', status: 'INTERVIEW_PENDING', version: 7 }])(
    'preserves QA without changing an absent, ineligible or already advanced application (%j)', async (application) => {
      m.appFindUnique.mockResolvedValueOnce(application);
      expect(await evaluateRoleplay(null, makeForm())).toMatchObject({ success: true });
      expect(m.transactionCommit).toHaveBeenCalledTimes(1);
      expect(m.appUpdateMany).not.toHaveBeenCalled();
      expect(m.eventCreate).not.toHaveBeenCalled();
      expect(m.notifyRecruitmentAdmins).not.toHaveBeenCalled();
      expect(m.notifyCandidateMilestone).not.toHaveBeenCalled();
    },
  );

  it('keeps a committed QA result successful even if post-commit notification fails', async () => {
    m.notifyRecruitmentAdmins.mockRejectedValueOnce(new Error('Synthetic notification failure'));
    expect(await evaluateRoleplay(null, makeForm())).toMatchObject({ success: true });
    expect(m.transactionCommit).toHaveBeenCalledTimes(1);
    expect(m.transactionRollback).not.toHaveBeenCalled();
  });

  it('rejects out-of-range dimension scores', async () => {
    const res = await evaluateRoleplay(null, makeForm({ protocolScore: '50' }));

    expect(res.success).toBe(false);
    expect(m.sessionFindUnique).not.toHaveBeenCalled();
  });

  it('applies the evaluation quota to the authenticated admin and stops before database writes when limited', async () => {
    m.rateLimit.mockReturnValue({ success: false, remaining: 0, resetAt: Date.now() + 60_000, retryAfter: 60 });

    const res = await evaluateRoleplay(null, makeForm());

    expect(res).toMatchObject({ success: false, code: 'RATE_LIMITED' });
    expect(m.rateLimit).toHaveBeenCalledWith('admin-1', expect.objectContaining({ keyPrefix: 'eval' }));
    expect(m.sessionFindUnique).not.toHaveBeenCalled();
    expect(m.qaCreate).not.toHaveBeenCalled();
  });

  it('does not expose database exceptions to an administrator through the action payload', async () => {
    const secret = 'postgresql://private:password@db.internal.invalid/evaluation';
    m.sessionFindUnique.mockRejectedValueOnce(new Error(secret));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await evaluateRoleplay(null, makeForm());
      expect(result.success).toBe(false);
      expect(result.code).toBe('INTERNAL_ERROR');
      expect(result.error).toContain('No fue posible evaluar el roleplay');
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(JSON.stringify(log.mock.calls)).not.toContain('db.internal.invalid');
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-user');
      expect(JSON.stringify(log.mock.calls)).not.toContain('password');
      expect(m.qaCreate).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('does not treat a Prisma error containing a known QA message as a business conflict', async () => {
    m.sessionFindUnique.mockRejectedValueOnce(new Error('Session already evaluated'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await evaluateRoleplay(null, makeForm());
      expect(result).toEqual({
        success: false,
        code: 'INTERNAL_ERROR',
        error: 'No fue posible evaluar el roleplay. Inténtalo nuevamente.',
      });
      expect(log).toHaveBeenCalledWith('Evaluate Roleplay Error:', 'Error');
      expect(m.qaCreate).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('requires admin authorization', async () => {
    m.actor = null;

    const res = await evaluateRoleplay(null, makeForm());

    expect(res.success).toBe(false);
    expect(m.sessionFindUnique).not.toHaveBeenCalled();
  });
  it('passes committed session ownership and results to the notification service', async () => {
    m.session = { ...m.session, interpreterId: 7, recruitmentCandidateId: null };
    const result = await evaluateRoleplay(null, makeForm());
    expect(result.success).toBe(true);
    expect(m.notifyRoleplayEvaluation).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-1', interpreterId: 7, recruitmentCandidateId: null,
      totalScore: expect.any(Number), passed: expect.any(Boolean),
    }));
    expect(m.sessionUpdate.mock.invocationCallOrder[0]).toBeLessThan(m.notifyRoleplayEvaluation.mock.invocationCallOrder[0]);
  });

  it('never publishes an evaluation notification when the claim fails', async () => {
    m.sessionUpdateMany.mockResolvedValueOnce({ count: 0 });
    expect((await evaluateRoleplay(null, makeForm())).success).toBe(false);
    expect(m.notifyRoleplayEvaluation).not.toHaveBeenCalled();
  });
});
