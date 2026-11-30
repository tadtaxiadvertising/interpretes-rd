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
vi.mock('@/lib/transcription/studio-result', () => ({ readStudioTranscriptionResult: vi.fn() }));

import { GET } from './route';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/security/rate-limit';
import { readStudioTranscriptionResult } from '@/lib/transcription/studio-result';
import { TranscriptionError } from '@/lib/transcription/groq';

const origin = 'https://studio.example.test';
const sourceId = '12345678-1234-4123-8123-123456789abc';
const batchId = 'abcdefab-abcd-4abc-8abc-abcdefabcdef';
const srt = '1\n00:00:00,000 --> 00:00:01,000\nSí\n';
function request(id = sourceId, batch = '') {
  const query = batch ? `&batchId=${batch}` : '';
  return new NextRequest(`${origin}/api/admin/roleplays/studio/transcription/result?sourceId=${id}${query}`, {
    headers: { origin },
  });
}

describe('Studio transcription result endpoint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('FRONTEND_ORIGIN', origin);
    vi.mocked(validateAction).mockResolvedValue({ user: { userId: 'admin-1', role: 'admin' } } as never);
    vi.mocked(applyRateLimit).mockReturnValue({ success: true } as never);
    vi.mocked(readStudioTranscriptionResult).mockResolvedValue({ sourceId, batchId, srt });
  });
  afterEach(() => vi.unstubAllEnvs());

  it('rejects non-admin sessions and mismatched bearers before reading text', async () => {
    vi.mocked(validateAction).mockResolvedValue({ error: 'Forbidden', code: 'UNAUTHORIZED' });
    expect((await GET(request() as never)).status).toBe(403);
    vi.mocked(validateAction).mockResolvedValue({ user: { userId: 'admin-1', role: 'admin' } } as never);
    vi.mocked(actorFromBearer).mockResolvedValue({ userId: 'other-admin', role: 'admin' } as never);
    const req = request();
    req.headers.set('authorization', 'Bearer fixture-token');
    expect((await GET(req as never)).status).toBe(403);
    expect(applyRateLimit).not.toHaveBeenCalled();
    expect(readStudioTranscriptionResult).not.toHaveBeenCalled();
  });

  it('rejects foreign origins and cross-site fetches before reading text', async () => {
    const foreign = request();
    foreign.headers.set('origin', 'https://other.example.test');
    expect((await GET(foreign as never)).status).toBe(403);
    const cross = request();
    cross.headers.delete('origin');
    cross.headers.set('sec-fetch-site', 'cross-site');
    expect((await GET(cross as never)).status).toBe(403);
    expect(readStudioTranscriptionResult).not.toHaveBeenCalled();
  });

  it('allows a same-origin GET without an explicit Origin header', async () => {
    const req = request();
    req.headers.delete('origin');
    req.headers.set('sec-fetch-site', 'same-origin');
    expect((await GET(req as never)).status).toBe(200);
  });

  it('rate-limits repeated reads of transcript text', async () => {
    vi.mocked(applyRateLimit).mockReturnValue({ success: false } as never);
    expect((await GET(request() as never)).status).toBe(429);
    expect(readStudioTranscriptionResult).not.toHaveBeenCalled();
  });

  it('maps disabled, invalid and incomplete states without provider details', async () => {
    vi.mocked(readStudioTranscriptionResult).mockRejectedValueOnce(new TranscriptionError('transcription_result_disabled'));
    expect((await GET(request() as never)).status).toBe(503);
    vi.mocked(readStudioTranscriptionResult).mockRejectedValueOnce(new TranscriptionError('invalid_studio_source'));
    expect((await GET(request('bad id') as never)).status).toBe(400);
    vi.mocked(readStudioTranscriptionResult).mockRejectedValueOnce(new TranscriptionError('transcript_not_ready'));
    expect((await GET(request() as never)).status).toBe(409);
  });

  it('returns the owner-bound SRT with private headers', async () => {
    const result = await GET(request(sourceId, batchId) as never);
    expect(result.status).toBe(200);
    expect(result.headers.get('Cache-Control')).toBe('private, no-store');
    expect(result.headers.get('Vary')).toContain('Authorization');
    expect(readStudioTranscriptionResult).toHaveBeenCalledWith({}, 'admin-1', sourceId, batchId);
    expect(await result.json()).toEqual({ success: true, sourceId, batchId, srt });
  });
});
