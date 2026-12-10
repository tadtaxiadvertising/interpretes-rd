import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  identity: null as any,
  session: null as any,
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  accessUpdateMany: vi.fn(),
  applicationFindUnique: vi.fn(),
  actorFromBearer: vi.fn(),
}));

vi.mock('@/lib/identity/resolve-user', () => ({
  resolveCurrentIdentity: async () => m.identity,
}));

vi.mock('@/lib/api-auth', () => ({ actorFromBearer: m.actorFromBearer }));

vi.mock('@/lib/prisma', () => ({
  default: {
    roleplaySession: { findUnique: m.findUnique, updateMany: m.updateMany },
    roleplayAccess: { updateMany: m.accessUpdateMany },
    recruitmentApplication: { findUnique: m.applicationFindUnique },
  },
}));

vi.mock('@/lib/security/rate-limit', () => ({
  applyRateLimit: () => ({ success: true }),
  createRateLimitHeaders: () => ({}),
  RATE_LIMITS: { sessionAccess: {} },
}));

import { POST } from '@/app/api/roleplay/session/[id]/start/route';

function makeRequest(cookieSessionId?: string, authorization?: string) {
  return new NextRequest('http://localhost/api/roleplay/session/sess-1/start', {
    method: 'POST',
    headers: {
      ...(cookieSessionId ? { cookie: `roleplay_session=${cookieSessionId}` } : {}),
      ...(authorization !== undefined ? { Authorization: authorization } : {}),
    },
  });
}

const params = Promise.resolve({ id: 'sess-1' });

const CANDIDATE_SESSION = {
  id: 'sess-1',
  status: 'DRAFT',
  interpreterId: null,
  recruitmentCandidateId: 5,
  scenarios: [{ baseAudioUrl: 'https://example.test/scenario.webm' }],
  access: { validatedAt: new Date('2026-11-14T09:00:00.000Z'), usedAt: null },
};

const INTERPRETER_SESSION = {
  id: 'sess-1',
  status: 'INVITED',
  interpreterId: 7,
  recruitmentCandidateId: null,
};

describe('POST /api/roleplay/session/[id]/start', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.identity = { userId: 'interpreter-user', role: 'interpreter', interpreterId: 7 };
    m.actorFromBearer.mockResolvedValue(null);
    m.session = INTERPRETER_SESSION;
    m.findUnique.mockImplementation(async () => m.session);
    m.updateMany.mockResolvedValue({ count: 1 });
    m.accessUpdateMany.mockResolvedValue({ count: 1 });
    m.applicationFindUnique.mockResolvedValue(null);
  });

  it('preserves cookie-only interpreter starts', async () => {
    const res = await POST(makeRequest(), { params });
    expect(res.status).toBe(200);
    expect(m.actorFromBearer).not.toHaveBeenCalled();
  });

  // Preserve the historical direct-start and resume success envelopes,
  // including the boolean resumed field consumed by existing clients.
  it.each([
    { status: 'DRAFT', expectedStatus: 'STARTED', resumed: false },
    { status: 'STARTED', expectedStatus: 'STARTED', resumed: true },
    { status: 'IN_PROGRESS', expectedStatus: 'IN_PROGRESS', resumed: true },
  ])('preserves the direct candidate response contract for $status', async ({ status, expectedStatus, resumed }) => {
    m.session = { ...CANDIDATE_SESSION, status };
    m.identity = { role: 'candidate', interpreterId: null, candidateId: 5 };
    m.applicationFindUnique.mockResolvedValue({ status: 'ROLEPLAY_PENDING' });
    const response = await POST(makeRequest('sess-1'), { params });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true, data: { sessionId: 'sess-1', status: expectedStatus, resumed },
    });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Vary')).toBe('Cookie, Authorization');
    expect(m.updateMany).toHaveBeenCalledTimes(resumed ? 0 : 1);
    expect(m.accessUpdateMany).toHaveBeenCalledTimes(resumed ? 0 : 1);
  });

  it.each(['DRAFT', 'STARTED', 'IN_PROGRESS'])('rejects partially incomplete candidate audio in $status without side effects', async (status) => {
    m.session = { ...CANDIDATE_SESSION, status, scenarios: [
      { baseAudioUrl: 'https://example.test/scenario.webm' },
      { baseAudioUrl: '   ' },
    ] };
    m.identity = { role: 'candidate', interpreterId: null, candidateId: 5 };
    m.applicationFindUnique.mockResolvedValue({ status: 'ROLEPLAY_PENDING' });
    const response = await POST(makeRequest('sess-1'), { params });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      success: false, error: 'Tu ejercicio de Roleplay está incompleto. Contacta al equipo de reclutamiento.',
    });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Vary')).toBe('Cookie, Authorization');
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects an invalid explicit Bearer before loading or mutating a session', async () => {
    const res = await POST(makeRequest(undefined, 'Bearer invalid'), { params });
    expect(res.status).toBe(401);
    expect(m.actorFromBearer).toHaveBeenCalledOnce();
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
  });

  it('denies a Bearer of another interpreter even if the cookie owns the roleplay', async () => {
    m.actorFromBearer.mockResolvedValue({
      userId: 'other-interpreter', role: 'interpreter', interpreterId: 7, candidateId: null,
    });
    const res = await POST(makeRequest(undefined, 'Bearer other'), { params });
    expect(res.status).toBe(403);
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('denies a matching user ID with a different interpreter record', async () => {
    m.actorFromBearer.mockResolvedValue({
      userId: 'interpreter-user', role: 'interpreter', interpreterId: 99, candidateId: null,
    });
    const res = await POST(makeRequest(undefined, 'Bearer wrong-ownership'), { params });
    expect(res.status).toBe(403);
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('allows matching cookie and verified Bearer identity for an interpreter', async () => {
    m.actorFromBearer.mockResolvedValue({
      userId: 'interpreter-user', role: 'interpreter', interpreterId: 7, candidateId: null,
    });
    const res = await POST(makeRequest(undefined, 'Bearer same-interpreter'), { params });
    expect(res.status).toBe(200);
    expect(m.updateMany).toHaveBeenCalledOnce();
    expect(m.accessUpdateMany).toHaveBeenCalledOnce();
  });

  it('denies mixed admin cookie and interpreter Bearer before touching a session', async () => {
    m.identity = { userId: 'admin-user', role: 'admin', interpreterId: null, candidateId: null };
    m.actorFromBearer.mockResolvedValue({
      userId: 'worker-user', role: 'interpreter', interpreterId: 7, candidateId: null,
    });
    const res = await POST(makeRequest(undefined, 'Bearer worker'), { params });
    expect(res.status).toBe(403);
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated callers before touching the database', async () => {
    m.identity = null;

    const res = await POST(makeRequest(), { params });

    expect(res.status).toBe(401);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Vary')).toBe('Cookie, Authorization');
    expect(m.findUnique).not.toHaveBeenCalled();
  });

  it('rejects roleplay start before onboarding is complete', async () => {
    m.identity = {
      role: 'interpreter',
      interpreterId: 7,
      eligibility: { needsOnboarding: true },
    };

    const res = await POST(makeRequest(), { params });

    expect(res.status).toBe(403);
    expect(m.findUnique).toHaveBeenCalled();
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects a candidate session when the session cookie is missing', async () => {
    m.session = CANDIDATE_SESSION;
    m.identity = { role: 'candidate', interpreterId: null, candidateId: 5 };

    const res = await POST(makeRequest(), { params });

    expect(res.status).toBe(403);
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a candidate session when the cookie points at another session', async () => {
    m.session = CANDIDATE_SESSION;
    m.identity = { role: 'interpreter', interpreterId: null };

    const res = await POST(makeRequest('sess-other'), { params });

    expect(res.status).toBe(403);
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('rejects an interpreter session for a different interpreter', async () => {
    m.session = INTERPRETER_SESSION;
    m.identity = { role: 'interpreter', interpreterId: 999 };

    const res = await POST(makeRequest(), { params });

    expect(res.status).toBe(403);
    expect(m.updateMany).not.toHaveBeenCalled();
  });
  it('does not let a legacy interpreter link override candidate ownership', async () => {
    m.session = { ...CANDIDATE_SESSION, interpreterId: 7 };
    m.identity = { role: 'interpreter', interpreterId: 7, candidateId: null };

    const res = await POST(makeRequest('sess-1'), { params });

    expect(res.status).toBe(403);
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    { access: null, reason: 'no invitation record' },
    { access: { validatedAt: null, usedAt: null }, reason: 'unvalidated invitation' },
    { access: { validatedAt: new Date(), usedAt: new Date() }, reason: 'consumed invitation' },
  ])('does not start candidate roleplay with $reason even when the cookie matches', async ({ access }) => {
    m.session = { ...CANDIDATE_SESSION, access };
    m.identity = { role: 'candidate', interpreterId: null, candidateId: 5 };
    m.applicationFindUnique.mockResolvedValue({ status: 'ROLEPLAY_PENDING' });

    const res = await POST(makeRequest('sess-1'), { params });
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.success).toBe(false);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
    expect(m.applicationFindUnique).not.toHaveBeenCalled();
  });

  it('rejects an already-active candidate session when its invitation becomes consumed', async () => {
    m.session = {
      ...CANDIDATE_SESSION,
      status: 'IN_PROGRESS',
      access: { validatedAt: new Date(), usedAt: new Date() },
    };
    m.identity = { role: 'candidate', interpreterId: null, candidateId: 5 };
    const res = await POST(makeRequest('sess-1'), { params });
    expect(res.status).toBe(403);
    expect(m.findUnique).toHaveBeenCalledTimes(1);
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('allows an eligible recruitment candidate to start Roleplay without interpreter onboarding', async () => {
    m.session = CANDIDATE_SESSION;
    m.identity = {
      role: 'candidate',
      interpreterId: null,
      candidateId: 5,
      eligibility: { needsOnboarding: true },
    };
    m.applicationFindUnique.mockResolvedValue({ status: 'ROLEPLAY_PENDING' });

    const res = await POST(makeRequest('sess-1'), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('STARTED');
    expect(m.updateMany).toHaveBeenCalled();
  });

  it.each([[], [{ baseAudioUrl: '' }], [{ baseAudioUrl: '   ' }]])('rejects an incomplete candidate exercise', async (scenarios) => {
    m.session = { ...CANDIDATE_SESSION, scenarios };
    m.identity = { role: 'candidate', interpreterId: null, candidateId: 5 };
    m.applicationFindUnique.mockResolvedValue({ status: 'ROLEPLAY_PENDING' });
    expect((await POST(makeRequest('sess-1'), { params })).status).toBe(409);
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects candidate readiness drift after a concurrent start', async () => {
    m.session = CANDIDATE_SESSION;
    m.identity = { role: 'candidate', interpreterId: null, candidateId: 5 };
    m.applicationFindUnique.mockResolvedValue({ status: 'ROLEPLAY_PENDING' });
    m.findUnique.mockResolvedValueOnce(CANDIDATE_SESSION)
      .mockResolvedValueOnce({ id: 'sess-1', status: 'STARTED', scenarios: [{ baseAudioUrl: '' }] });
    m.updateMany.mockResolvedValueOnce({ count: 0 });
    expect((await POST(makeRequest('sess-1'), { params })).status).toBe(409);
    expect(m.updateMany).toHaveBeenCalledWith({ where: {
      id: 'sess-1', status: 'DRAFT', recruitmentCandidateId: 5, scenarios: { some: {}, none: { baseAudioUrl: '' } },
    }, data: { status: 'STARTED' } });
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects an existing active candidate exercise with incomplete audio', async () => {
    m.session = { ...CANDIDATE_SESSION, status: 'STARTED', scenarios: [] };
    m.identity = { role: 'candidate', interpreterId: null, candidateId: 5 };
    m.applicationFindUnique.mockResolvedValue({ status: 'ROLEPLAY_PENDING' });
    expect((await POST(makeRequest('sess-1'), { params })).status).toBe(409);
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects a stale candidate session cookie when the application is no longer eligible', async () => {
    m.session = CANDIDATE_SESSION;
    m.identity = {
      role: 'candidate',
      interpreterId: null,
      candidateId: 5,
      eligibility: { needsOnboarding: false },
    };
    m.applicationFindUnique.mockResolvedValue({ status: 'REJECTED' });

    const res = await POST(makeRequest('sess-1'), { params });

    expect(res.status).toBe(409);
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
  });

  it('does not allow a candidate to bypass induction before Roleplay', async () => {
    m.session = CANDIDATE_SESSION;
    m.identity = {
      role: 'candidate',
      interpreterId: null,
      candidateId: 5,
      eligibility: { needsOnboarding: false },
    };
    m.applicationFindUnique.mockResolvedValue({ status: 'APPLIED' });

    const res = await POST(makeRequest('sess-1'), { params });

    expect(res.status).toBe(409);
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
  });

  it('allows a retry for an application in ROLEPLAY_REVIEW', async () => {
    m.session = CANDIDATE_SESSION;
    m.identity = {
      role: 'candidate',
      interpreterId: null,
      candidateId: 5,
      eligibility: { needsOnboarding: false },
    };
    m.applicationFindUnique.mockResolvedValue({ status: 'ROLEPLAY_REVIEW' });
    m.updateMany.mockResolvedValue({ count: 1 });

    const res = await POST(makeRequest('sess-1'), { params });

    expect(res.status).toBe(200);
    expect(m.updateMany).toHaveBeenCalled();
  });

  it('transitions a pre-start session to STARTED for its owner', async () => {
    const res = await POST(makeRequest(), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('STARTED');
    expect(body.data.resumed).toBe(false);
    expect(m.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sess-1', status: 'INVITED' },
        data: { status: 'STARTED' },
      })
    );
    expect(m.accessUpdateMany).toHaveBeenCalledTimes(1);
  });

  it('starts a historical interpreter draft only with persisted scenarios in the atomic predicate', async () => {
    m.session = { ...INTERPRETER_SESSION, status: 'DRAFT' };
    const res = await POST(makeRequest(), { params });
    expect(res.status).toBe(200);
    expect(m.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'sess-1', status: 'DRAFT', interpreterId: 7, recruitmentCandidateId: null,
        scenarios: { some: {}, none: { baseAudioUrl: '' } },
      },
      data: { status: 'STARTED' },
    });
  });

  it('rejects an incomplete legacy interpreter draft when the readiness predicate matches no row', async () => {
    m.session = { ...INTERPRETER_SESSION, status: 'DRAFT' };
    m.updateMany.mockResolvedValueOnce({ count: 0 });
    const res = await POST(makeRequest(), { params });
    expect(res.status).toBe(409);
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
  });

  it('is idempotent for a session already in progress', async () => {
    m.session = { ...INTERPRETER_SESSION, status: 'STARTED' };

    const res = await POST(makeRequest(), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.resumed).toBe(true);
    expect(m.updateMany).not.toHaveBeenCalled();
  });


  it('never resumes an active session that became terminal before the second read', async () => {
    m.findUnique
      .mockResolvedValueOnce({ ...INTERPRETER_SESSION, status: 'IN_PROGRESS' })
      .mockResolvedValueOnce({ id: 'sess-1', status: 'SUBMITTED' });
    const res = await POST(makeRequest(), { params });
    expect(res.status).toBe(409);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(m.findUnique).toHaveBeenCalledTimes(2);
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
  });

  it('uses the current active status for a valid concurrent resume', async () => {
    m.findUnique
      .mockResolvedValueOnce({ ...INTERPRETER_SESSION, status: 'STARTED' })
      .mockResolvedValueOnce({ id: 'sess-1', status: 'IN_PROGRESS' });
    const res = await POST(makeRequest(), { params });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.status).toBe('IN_PROGRESS');
    expect(body.data.resumed).toBe(true);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Vary')).toBe('Cookie, Authorization');
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('does not overwrite a submitted state when it changes after the initial read', async () => {
    m.findUnique
      .mockResolvedValueOnce(INTERPRETER_SESSION)
      .mockResolvedValueOnce({ id: 'sess-1', status: 'SUBMITTED' });
    m.updateMany.mockResolvedValue({ count: 0 });

    const res = await POST(makeRequest(), { params });
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.success).toBe(false);
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { id: 'sess-1', status: 'INVITED' },
      data: { status: 'STARTED' },
    });
    expect(m.accessUpdateMany).not.toHaveBeenCalled();
  });

  it('refuses to restart a submitted session', async () => {
    m.session = { ...INTERPRETER_SESSION, status: 'SUBMITTED' };

    const res = await POST(makeRequest(), { params });

    expect(res.status).toBe(409);
    expect(m.updateMany).not.toHaveBeenCalled();
  });
  it('does not log an injected error name containing sensitive data', async () => {
    const injected = new Error('Internal error');
    injected.name = 'Bearer PRIVATE_SESSION_TOKEN';
    m.findUnique.mockRejectedValueOnce(injected);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await POST(makeRequest(), { params });
      expect(response.status).toBe(500);
      expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_SESSION_TOKEN');
      expect(log).toHaveBeenCalledWith('Start Session Error:', 'Error');
    } finally {
      log.mockRestore();
    }
  });

  it('returns a generic private error when a roleplay database query fails', async () => {
    const secret = 'postgresql://db-user:private-pass@internal.invalid/health';
    m.findUnique.mockRejectedValueOnce(new Error(secret));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await POST(makeRequest(), { params });
      const body = await response.json();
      expect(response.status).toBe(500);
      expect(body.error).toContain('No fue posible iniciar el roleplay');
      expect(JSON.stringify(body)).not.toContain(secret);
      expect(JSON.stringify(log.mock.calls)).not.toContain('db-user');
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-pass');
      expect(JSON.stringify(log.mock.calls)).not.toContain('internal.invalid');
      expect(log).toHaveBeenCalledWith('Start Session Error:', 'Error');
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(m.updateMany).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

});
