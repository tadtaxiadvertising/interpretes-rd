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
vi.mock('@/lib/transcription/runtime', () => ({ getRuntimeTextReviewer: vi.fn() }));
vi.mock('@/lib/transcription/studio-text-review', () => ({ reviewStudioTranscription: vi.fn() }));

import { POST } from './route';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/security/rate-limit';
import { getRuntimeTextReviewer } from '@/lib/transcription/runtime';
import { reviewStudioTranscription } from '@/lib/transcription/studio-text-review';
import { TranscriptionError } from '@/lib/transcription/groq';

const origin = 'https://studio.example.test';
const sourceId = '12345678-1234-4123-8123-123456789abc';
const batchId = 'abcdefab-abcd-4abc-8abc-abcdefabcdef';
const reviewer = { review: vi.fn() };
const result = {
  sourceId,
  batchId,
  model: 'openai/gpt-oss-20b',
  reviewedChars: 2,
  suggestions: [{ excerpt: 'Sí', suggestion: 'Sí.', reason: 'Puntuación' }],
};

function request(body: unknown = { sourceId, batchId }, init: { origin?: string | null; authorization?: string; raw?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (init.origin !== null) headers.origin = init.origin ?? origin;
  if (init.authorization) headers.authorization = init.authorization;
  return new NextRequest(`${origin}/api/admin/roleplays/studio/transcription/review`, {
    method: 'POST', headers, body: init.raw ?? JSON.stringify(body),
  });
}

describe('Studio advisory text review endpoint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('FRONTEND_ORIGIN', origin);
    vi.stubEnv('TRANSCRIPTION_ENABLED', 'true');
    vi.stubEnv('TRANSCRIPTION_TEXT_ENABLED', 'true');
    vi.stubEnv('TRANSCRIPTION_STORAGE_MAINTENANCE', 'false');
    vi.mocked(validateAction).mockResolvedValue({ user: { userId: 'admin-1', role: 'admin' } } as never);
    vi.mocked(applyRateLimit).mockReturnValue({ success: true } as never);
    vi.mocked(getRuntimeTextReviewer).mockReturnValue(reviewer as never);
    vi.mocked(reviewStudioTranscription).mockResolvedValue(result);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('rejects non-admin sessions and mismatched bearers before any work', async () => {
    vi.mocked(validateAction).mockResolvedValue({ error: 'Forbidden', code: 'UNAUTHORIZED' });
    expect((await POST(request() as never)).status).toBe(403);
    vi.mocked(validateAction).mockResolvedValue({ user: { userId: 'admin-1', role: 'admin' } } as never);
    vi.mocked(actorFromBearer).mockResolvedValue({ userId: 'other-admin', role: 'admin' } as never);
    expect((await POST(request({ sourceId }, { authorization: 'Bearer fixture' }) as never)).status).toBe(403);
    expect(applyRateLimit).not.toHaveBeenCalled();
    expect(getRuntimeTextReviewer).not.toHaveBeenCalled();
  });

  it('requires the exact same origin', async () => {
    expect((await POST(request({ sourceId }, { origin: 'https://other.example.test' }) as never)).status).toBe(403);
    expect((await POST(request({ sourceId }, { origin: null }) as never)).status).toBe(403);
    expect(reviewStudioTranscription).not.toHaveBeenCalled();
  });

  it('fails closed while the text flags are disabled', async () => {
    vi.stubEnv('TRANSCRIPTION_TEXT_ENABLED', 'false');
    expect((await POST(request() as never)).status).toBe(503);
    vi.stubEnv('TRANSCRIPTION_TEXT_ENABLED', 'true');
    vi.stubEnv('TRANSCRIPTION_STORAGE_MAINTENANCE', 'true');
    expect((await POST(request() as never)).status).toBe(503);
    expect(applyRateLimit).not.toHaveBeenCalled();
    expect(getRuntimeTextReviewer).not.toHaveBeenCalled();
  });

  it('rate-limits human-triggered reviews', async () => {
    vi.mocked(applyRateLimit).mockReturnValue({ success: false } as never);
    expect((await POST(request() as never)).status).toBe(429);
    expect(reviewStudioTranscription).not.toHaveBeenCalled();
  });

  it('rejects malformed, incomplete and oversized bodies', async () => {
    expect((await POST(request(null, { raw: '{' }) as never)).status).toBe(400);
    expect((await POST(request({ batchId }) as never)).status).toBe(400);
    expect((await POST(request({ sourceId, batchId: 5 }) as never)).status).toBe(400);
    const oversized = request({ sourceId });
    oversized.headers.set('content-length', '5000');
    expect((await POST(oversized as never)).status).toBe(413);
    expect((await POST(request({ sourceId }, { raw: JSON.stringify({ sourceId, pad: 'x'.repeat(5_000) }) }) as never)).status).toBe(413);
    expect(getRuntimeTextReviewer).not.toHaveBeenCalled();
  });

  it('maps library and configuration failures without provider details', async () => {
    const cases: [string, number][] = [
      ['text_review_disabled', 503],
      ['text_vault_selection_unverified', 503],
      ['free_tier_unconfirmed', 503],
      ['external_text_unapproved', 503],
      ['missing_credentials', 503],
      ['text_quota_unconfirmed', 503],
      ['invalid_text_quota_configuration', 503],
      ['text_quota_unavailable', 503],
      ['invalid_studio_source', 400],
      ['transcript_not_ready', 409],
      ['transcript_review_too_large', 413],
      ['local_text_quota_exhausted', 429],
      ['quota_exhausted', 429],
      ['text_provider_failure', 422],
      ['invalid_response', 422],
    ];
    for (const [code, status] of cases) {
      vi.mocked(reviewStudioTranscription).mockRejectedValueOnce(new TranscriptionError(code));
      const response = await POST(request() as never);
      expect(response.status).toBe(status);
      expect(await response.text()).not.toContain(code);
    }
  });

  it('returns owner-bound advisory suggestions with private headers', async () => {
    const response = await POST(request() as never);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Vary')).toContain('Authorization');
    expect(getRuntimeTextReviewer).toHaveBeenCalledTimes(1);
    expect(reviewStudioTranscription).toHaveBeenCalledWith({}, reviewer, 'admin-1', sourceId, batchId);
    expect(await response.json()).toEqual({ success: true, ...result });
  });

  it('defaults a missing batch to the latest owner-bound batch', async () => {
    await POST(request({ sourceId }) as never);
    expect(reviewStudioTranscription).toHaveBeenCalledWith({}, reviewer, 'admin-1', sourceId, null);
  });
});
