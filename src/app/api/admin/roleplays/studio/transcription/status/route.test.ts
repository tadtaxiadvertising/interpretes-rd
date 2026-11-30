// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth/actions', () => ({ validateAction: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({ actorFromBearer: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ getRawPool: vi.fn(() => ({})) }));
vi.mock('@/lib/security/rate-limit', () => ({
  applyRateLimit: vi.fn(),
  RATE_LIMITS: { sessionAccess: { maxRequests: 30, windowMs: 60_000 } },
}));
vi.mock('@/lib/transcription/studio-status', () => ({ readStudioTranscriptionStatus: vi.fn() }));

import { GET } from './route';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/security/rate-limit';
import { readStudioTranscriptionStatus } from '@/lib/transcription/studio-status';
import { TranscriptionError } from '@/lib/transcription/groq';

const origin = 'https://studio.example.test';
const sourceId = '12345678-1234-4123-8123-123456789abc';
function request(id = sourceId) {
  return new NextRequest(`${origin}/api/admin/roleplays/studio/transcription/status?sourceId=${id}`, {
    headers: { origin },
  });
}

describe('Studio transcription status endpoint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('FRONTEND_ORIGIN', origin);
    vi.mocked(validateAction).mockResolvedValue({ user: { userId: 'admin-1', role: 'admin' } } as never);
    vi.mocked(applyRateLimit).mockReturnValue({ success: true } as never);
    vi.mocked(readStudioTranscriptionStatus).mockResolvedValue([{
      id: 'batch', total: 2, completed: 1, pending: 1, waitingQuota: 0,
      processing: 0, reviewRequired: 0, updatedAt: null, canReconstruct: false,
    }]);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('rejects non-admin sessions before rate limiting or reading status', async () => {
    vi.mocked(validateAction).mockResolvedValue({ error: 'Forbidden', code: 'UNAUTHORIZED' });
    const result = await GET(request() as never);
    expect(result.status).toBe(403);
    expect(applyRateLimit).not.toHaveBeenCalled();
    expect(readStudioTranscriptionStatus).not.toHaveBeenCalled();
  });

  it('rejects a bearer that does not match the admin session', async () => {
    vi.mocked(actorFromBearer).mockResolvedValue({ userId: 'other-admin', role: 'admin' } as never);
    const req = request();
    req.headers.set('authorization', 'Bearer fixture-token');
    const result = await GET(req as never);
    expect(result.status).toBe(403);
    expect(readStudioTranscriptionStatus).not.toHaveBeenCalled();
  });

  it('rejects a foreign origin before rate limiting or reading status', async () => {
    const req = request();
    req.headers.set('origin', 'https://other.example.test');
    expect((await GET(req as never)).status).toBe(403);
    expect(applyRateLimit).not.toHaveBeenCalled();
    expect(readStudioTranscriptionStatus).not.toHaveBeenCalled();
  });

  it('allows a same-origin GET that omits Origin but declares Sec-Fetch-Site', async () => {
    const req = request();
    req.headers.delete('origin');
    req.headers.set('sec-fetch-site', 'same-origin');
    expect((await GET(req as never)).status).toBe(200);
  });

  it('rejects cross-site fetch metadata', async () => {
    const req = request();
    req.headers.delete('origin');
    req.headers.set('sec-fetch-site', 'cross-site');
    expect((await GET(req as never)).status).toBe(403);
    expect(readStudioTranscriptionStatus).not.toHaveBeenCalled();
  });

  it('rate-limits repeated polling', async () => {
    vi.mocked(applyRateLimit).mockReturnValue({ success: false } as never);
    expect((await GET(request() as never)).status).toBe(429);
    expect(readStudioTranscriptionStatus).not.toHaveBeenCalled();
  });

  it('maps disabled and invalid source errors without leaking details', async () => {
    vi.mocked(readStudioTranscriptionStatus).mockRejectedValueOnce(new TranscriptionError('transcription_status_disabled'));
    expect((await GET(request() as never)).status).toBe(503);
    vi.mocked(readStudioTranscriptionStatus).mockRejectedValueOnce(new TranscriptionError('invalid_studio_source'));
    expect((await GET(request('bad id') as never)).status).toBe(400);
  });

  it('returns owner-scoped aggregate progress with private headers', async () => {
    const result = await GET(request() as never);
    expect(result.status).toBe(200);
    expect(result.headers.get('Cache-Control')).toBe('private, no-store');
    expect(result.headers.get('Vary')).toContain('Cookie');
    expect(readStudioTranscriptionStatus).toHaveBeenCalledWith({}, 'admin-1', sourceId);
    expect(await result.json()).toMatchObject({ success: true, sourceId, batches: [{ total: 2, completed: 1 }] });
  });
});
