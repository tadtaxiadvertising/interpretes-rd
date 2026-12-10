import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  identity: null as any,
  openingQuery: vi.fn(),
  accessFindUnique: vi.fn(),
  accessUpdate: vi.fn(),
  sessionUpdateMany: vi.fn(),
  sessionFindUnique: vi.fn(),
  setCookie: vi.fn(),
  applyRateLimit: vi.fn(),
  actorFromBearer: vi.fn(),
}));

vi.mock('@/lib/identity/resolve-user', () => ({
  resolveCurrentIdentity: async () => m.identity,
}));

vi.mock('@/lib/api-auth', () => ({ actorFromBearer: m.actorFromBearer }));

vi.mock('@/lib/prisma', () => ({
  default: {
    $queryRaw: m.openingQuery,
    roleplayAccess: {
      findUnique: m.accessFindUnique,
      update: m.accessUpdate,
    },
    roleplaySession: {
      updateMany: m.sessionUpdateMany,
      findUnique: m.sessionFindUnique,
    },
  },
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({ set: m.setCookie }),
}));
vi.mock('@/lib/security/rate-limit', () => ({
  applyRateLimit: m.applyRateLimit,
  createRateLimitHeaders: vi.fn(() => ({})),
  RATE_LIMITS: { inviteValidation: { maxRequests: 5, windowMs: 60_000, keyPrefix: 'invite' } },
}));

import { POST } from '@/app/api/roleplay/start/route';

function makeRequest(token = 'secret-token', authorization?: string) {
  return new NextRequest('http://localhost/api/roleplay/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(authorization !== undefined ? { Authorization: authorization } : {}) },
    body: JSON.stringify({ token }),
  });
}

describe('POST /api/roleplay/start race protection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.identity = { userId: 'candidate-owner', role: 'candidate', candidateId: 5, interpreterId: null };
    m.actorFromBearer.mockResolvedValue(null);
    m.applyRateLimit.mockReturnValue({ success: true });
    m.accessFindUnique.mockResolvedValue({
      id: 'access-1',
      sessionId: 'session-1',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      session: {
        id: 'session-1',
        status: 'DRAFT',
        baseAudioUrl: 'https://example.test/base.webm', recruitmentCandidateId: 5, interpreterId: null,
        scenarios: [{ baseAudioUrl: 'https://example.test/scenario.webm' }],
      },
    });
    m.accessUpdate.mockResolvedValue({ id: 'access-1' });
    m.sessionUpdateMany.mockResolvedValue({ count: 1 });
    m.sessionFindUnique.mockResolvedValue({ status: 'STARTED', scenarios: [{ baseAudioUrl: 'https://example.test/scenario.webm' }] });
  });

  afterEach(() => vi.unstubAllEnvs());

  it('binds the valid invitation without exposing audio while the opening is pending', async () => {
    vi.stubEnv('ROLEPLAY_BILINGUAL_OPENING_API_ENABLED', 'true');
    m.openingQuery.mockResolvedValueOnce([{ required: true }]);
    const response = await POST(makeRequest('secret-token'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.data.baseAudioUrl).toBeNull();
    expect(m.setCookie).toHaveBeenCalled();
  });

  // The registered historical frontend revision returned this exact success
  // envelope. Preserve its keys while adding the stricter candidate gate.
  it('preserves the historical invitation response contract for a complete exercise', async () => {
    vi.stubEnv('ROLEPLAY_BILINGUAL_OPENING_API_ENABLED', 'false');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    const response = await POST(makeRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true, data: { sessionId: 'session-1', baseAudioUrl: 'https://example.test/base.webm' },
    });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Vary')).toBe('Cookie, Authorization');
    expect(m.setCookie).toHaveBeenCalledWith('roleplay_session', 'session-1', expect.objectContaining({
      httpOnly: true, sameSite: 'lax', path: '/',
    }));
  });

  it('returns a private historical error envelope for a partially incomplete exercise', async () => {
    const access = await m.accessFindUnique();
    m.accessFindUnique.mockResolvedValueOnce({
      ...access, session: { ...access.session, scenarios: [
        { baseAudioUrl: 'https://example.test/scenario.webm' },
        { baseAudioUrl: '   ' },
      ] },
    });
    const response = await POST(makeRequest());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      success: false, error: 'Tu ejercicio de Roleplay está incompleto. Contacta al equipo de reclutamiento.',
    });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Vary')).toBe('Cookie, Authorization');
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.accessUpdate).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('rejects an invalid explicit Bearer before reading or changing invitations', async () => {
    const res = await POST(makeRequest('secret-token', 'Bearer invalid'));
    expect(res.status).toBe(401);
    expect(m.accessFindUnique).not.toHaveBeenCalled();
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('rejects a Bearer for a different candidate before starting a session', async () => {
    m.actorFromBearer.mockResolvedValue({
      userId: 'another-user', role: 'candidate', candidateId: 5, interpreterId: null,
    });
    const res = await POST(makeRequest('secret-token', 'Bearer another'));
    expect(res.status).toBe(403);
    expect(m.accessFindUnique).not.toHaveBeenCalled();
    expect(m.accessUpdate).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('allows a Bearer matching the cookie identity for a valid invitation', async () => {
    m.actorFromBearer.mockResolvedValue({
      userId: 'candidate-owner', role: 'candidate', candidateId: 5, interpreterId: null,
    });
    const res = await POST(makeRequest('secret-token', 'Bearer same-candidate'));
    expect(res.status).toBe(200);
    expect(m.setCookie).toHaveBeenCalledOnce();
  });

  it('requires authentication before looking up a bearer invitation', async () => {
    m.identity = null;
    const response = await POST(makeRequest());
    expect(response.status).toBe(401);
    expect(m.accessFindUnique).not.toHaveBeenCalled();
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('rejects a different candidate even if they possess a valid invitation', async () => {
    m.identity = { role: 'candidate', candidateId: 99, interpreterId: null };
    const response = await POST(makeRequest());
    expect(response.status).toBe(403);
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.accessUpdate).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('rejects an interpreter trying to start a legacy dual-linked candidate session', async () => {
    m.identity = { role: 'interpreter', candidateId: null, interpreterId: 7 };
    m.accessFindUnique.mockResolvedValueOnce({
      id: 'access-1',
      sessionId: 'session-1',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      session: { id: 'session-1', status: 'DRAFT', baseAudioUrl: 'https://example.test/base.webm', recruitmentCandidateId: 5, interpreterId: 7 },
    });
    const response = await POST(makeRequest());
    expect(response.status).toBe(403);
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('uses compare-and-set before marking the invitation started', async () => {
    const response = await POST(makeRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(m.sessionUpdateMany).toHaveBeenCalledWith({
      where: { id: 'session-1', status: 'DRAFT', recruitmentCandidateId: 5, scenarios: { some: {}, none: { baseAudioUrl: '' } } },
      data: { status: 'STARTED' },
    });
    expect(m.accessUpdate).toHaveBeenCalledWith({
      where: { id: 'access-1' },
      data: { startedAt: expect.any(Date), validatedAt: expect.any(Date) },
    });
    const accessData = m.accessUpdate.mock.calls[0][0].data;
    expect(accessData.startedAt.getTime()).toBe(accessData.validatedAt.getTime());
    expect(accessData).not.toHaveProperty('usedAt');
    expect(m.setCookie).toHaveBeenCalledWith('roleplay_session', 'session-1', expect.any(Object));
  });

  it.each([[], [{ baseAudioUrl: '' }], [{ baseAudioUrl: '   ' }]])('rejects incomplete candidate audio before starting', async (scenarios) => {
    const access = await m.accessFindUnique();
    m.accessFindUnique.mockResolvedValueOnce({ ...access, session: { ...access.session, scenarios } });
    const response = await POST(makeRequest());
    expect(response.status).toBe(409);
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.accessUpdate).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('rejects a concurrent resume when the candidate scenario becomes incomplete', async () => {
    m.sessionUpdateMany.mockResolvedValueOnce({ count: 0 });
    m.sessionFindUnique.mockResolvedValueOnce({ status: 'STARTED', scenarios: [{ baseAudioUrl: '' }] });
    expect((await POST(makeRequest())).status).toBe(409);
    expect(m.accessUpdate).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('rejects a terminal transition race without issuing a cookie', async () => {
    m.sessionUpdateMany.mockResolvedValue({ count: 0 });
    m.sessionFindUnique.mockResolvedValue({ status: 'EVALUATED' });

    const response = await POST(makeRequest());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.success).toBe(false);
    expect(m.accessUpdate).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('resumes when a concurrent request already started the session', async () => {
    m.sessionUpdateMany.mockResolvedValue({ count: 0 });
    m.sessionFindUnique.mockResolvedValue({ status: 'STARTED', scenarios: [{ baseAudioUrl: 'https://example.test/scenario.webm' }] });

    const response = await POST(makeRequest());

    expect(response.status).toBe(200);
    expect(m.accessUpdate).toHaveBeenCalledWith({
      where: { id: 'access-1' },
      data: { startedAt: expect.any(Date), validatedAt: expect.any(Date) },
    });
    expect(m.setCookie).toHaveBeenCalledWith('roleplay_session', 'session-1', expect.any(Object));
  });
  it('resumes an already STARTED invitation with its original startedAt', async () => {
    const originalStartedAt = new Date('2026-11-13T20:00:00.000Z');
    const access = await m.accessFindUnique();
    m.accessFindUnique.mockResolvedValue({
      ...access,
      startedAt: originalStartedAt,
      session: { ...access.session, status: 'STARTED' },
    });

    const response = await POST(makeRequest());
    expect(response.status).toBe(200);
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.sessionFindUnique).toHaveBeenCalledWith({
      where: { id: 'session-1', recruitmentCandidateId: 5, scenarios: { some: {}, none: { baseAudioUrl: '' } } },
      select: { status: true, scenarios: { select: { baseAudioUrl: true } } },
    });
    const update = m.accessUpdate.mock.calls[0][0];
    expect(update.data.startedAt).toBe(originalStartedAt);
    expect(update.data.validatedAt).toBeInstanceOf(Date);
    expect(update.data).not.toHaveProperty('usedAt');
    expect(m.setCookie).toHaveBeenCalledTimes(1);
  });

  it('recovers from an access validation failure after STARTED was committed', async () => {
    let persistedStatus = 'DRAFT';
    const access = await m.accessFindUnique();
    m.accessFindUnique.mockImplementation(async () => ({
      ...access,
      session: { ...access.session, status: persistedStatus },
    }));
    m.sessionUpdateMany.mockImplementation(async () => {
      persistedStatus = 'STARTED';
      return { count: 1 };
    });
    m.accessUpdate.mockRejectedValueOnce(new Error('temporary database failure'));
    m.accessUpdate.mockResolvedValue({ id: 'access-1' });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const first = await POST(makeRequest());
      expect(first.status).toBe(500);
      expect(m.setCookie).not.toHaveBeenCalled();
      const retry = await POST(makeRequest());
      expect(retry.status).toBe(200);
      expect(m.sessionUpdateMany).toHaveBeenCalledTimes(1);
      expect(m.accessUpdate).toHaveBeenCalledTimes(2);
      expect(m.setCookie).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });

  it('rejects a stale active invitation if the session was submitted during validation', async () => {
    const access = await m.accessFindUnique();
    m.accessFindUnique.mockResolvedValue({
      ...access,
      session: { ...access.session, status: 'IN_PROGRESS' },
    });
    m.sessionFindUnique.mockResolvedValue({ status: 'SUBMITTED' });
    const response = await POST(makeRequest());
    expect(response.status).toBe(409);
    expect(m.accessUpdate).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('refuses resume after invitation expiration even if session is already STARTED', async () => {
    const access = await m.accessFindUnique();
    m.accessFindUnique.mockResolvedValue({
      ...access,
      expiresAt: new Date('2020-01-01T00:00:00.000Z'),
      session: { ...access.session, status: 'STARTED' },
    });
    const response = await POST(makeRequest());
    expect(response.status).toBe(400);
    expect(m.sessionUpdateMany).not.toHaveBeenCalled();
    expect(m.accessUpdate).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('never reflects internal errors to token holders', async () => {
    const secret = 'postgresql://username:password@internal.invalid/roleplays';
    m.accessFindUnique.mockRejectedValueOnce(new Error(secret));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await POST(makeRequest('secret-token'));
      const body = await response.json();
      expect(response.status).toBe(500);
      expect(JSON.stringify(body)).not.toContain(secret);
      expect(JSON.stringify(body)).not.toContain('secret-token');
      expect(JSON.stringify(log.mock.calls)).not.toContain('username');
      expect(JSON.stringify(log.mock.calls)).not.toContain('password');
      expect(JSON.stringify(log.mock.calls)).not.toContain('internal.invalid');
      expect(body.error).toContain('No fue posible iniciar el roleplay');
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(m.setCookie).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('never logs injected exception names containing secret token material', async () => {
    const injected = new Error('Database failure');
    injected.name = 'Bearer-private-invite-secret';
    m.accessFindUnique.mockRejectedValueOnce(injected);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await POST(makeRequest());
      expect(response.status).toBe(500);
      expect(JSON.stringify(log.mock.calls)).not.toContain('Bearer-private-invite-secret');
      expect(log).toHaveBeenCalledWith('Start Roleplay Error:', 'Error');
      expect(m.setCookie).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('keeps invalid and expired legacy invitation responses private', async () => {
    const invalid = await POST(makeRequest('x'.repeat(513)));
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('Cache-Control')).toBe('private, no-store');
    expect(invalid.headers.get('Vary')).toBe('Cookie, Authorization');

    const access = await m.accessFindUnique();
    m.accessFindUnique.mockResolvedValueOnce({
      ...access,
      expiresAt: new Date('2020-01-01T00:00:00.000Z'),
    });
    const expired = await POST(makeRequest());
    expect(expired.status).toBe(400);
    expect(expired.headers.get('Cache-Control')).toBe('private, no-store');
    expect(expired.headers.get('Vary')).toBe('Cookie, Authorization');
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('never caches a successful start response containing the audio URL', async () => {
    const response = await POST(makeRequest());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Vary')).toBe('Cookie, Authorization');
  });

  it('rate-limits legacy token starts before a database lookup', async () => {
    m.applyRateLimit.mockReturnValueOnce({ success: false });
    const response = await POST(makeRequest());
    expect(response.status).toBe(429);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(m.accessFindUnique).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

  it('rejects unexpectedly long tokens before querying invitation records', async () => {
    const response = await POST(makeRequest('x'.repeat(513)));
    expect(response.status).toBe(400);
    expect(m.accessFindUnique).not.toHaveBeenCalled();
    expect(m.setCookie).not.toHaveBeenCalled();
  });

});
