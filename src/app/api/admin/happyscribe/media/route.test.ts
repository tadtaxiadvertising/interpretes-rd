// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { issueHappyScribeImportProof } from '@/lib/roleplay/happyscribe-import-proof';
import { getHappyScribeSettings } from '@/lib/roleplay/happyscribe-settings';
import { HAPPY_SCRIBE_LIST_MAX_BYTES, HAPPY_SCRIBE_PROBE_MAX_BYTES } from '@/lib/roleplay/happyscribe-probe';

const mocks = vi.hoisted(() => ({
  validateAction: vi.fn(),
  actorFromBearer: vi.fn(),
  applyRateLimit: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('@/lib/auth/actions', () => ({ validateAction: mocks.validateAction }));
vi.mock('@/lib/api-auth', () => ({ actorFromBearer: mocks.actorFromBearer }));
vi.mock('@/lib/roleplay/happyscribe-settings', () => ({
  getHappyScribeSettings: vi.fn(async () => ({
    token: process.env.HAPPY_SCRIBE_API_TOKEN || '',
    organizationId: process.env.HAPPY_SCRIBE_ORGANIZATION_ID || '',
    mediaImportEnabled: process.env.HAPPY_SCRIBE_MEDIA_PROXY_ENABLED === 'true',
  })),
}));

vi.mock('@/lib/security/rate-limit', () => ({
  RATE_LIMITS: { audioUpload: { windowMs: 60_000, maxRequests: 3 } },
  applyRateLimit: mocks.applyRateLimit,
  createRateLimitHeaders: vi.fn(() => new Headers()),
}));

import { POST } from './route';

const transcriptionId = 'a'.repeat(32);
const organizationId = '123456';
const userId = 'admin-test';
function validProof() {
  return issueHappyScribeImportProof({
    id: transcriptionId,
    organizationId, userId,
    token: process.env.HAPPY_SCRIBE_API_TOKEN || '',
  });
}

function request(signal?: AbortSignal) {
  return new NextRequest('http://localhost/api/admin/happyscribe/media', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: transcriptionId, proof: validProof() }),
  });
}

describe('HappyScribe original media import', () => {
  beforeEach(() => {
    mocks.actorFromBearer.mockReset();
    mocks.validateAction.mockReset().mockResolvedValue({ user: { userId: 'admin-test' } });
    mocks.applyRateLimit.mockReset().mockReturnValue({ success: true });
    mocks.fetch.mockReset();
    vi.stubGlobal('fetch', mocks.fetch);
    vi.stubEnv('HAPPY_SCRIBE_API_TOKEN', 'test-only-token');
    vi.stubEnv('HAPPY_SCRIBE_ORGANIZATION_ID', organizationId);
    vi.stubEnv('HAPPY_SCRIBE_MEDIA_PROXY_ENABLED', 'true');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('does not contact the provider unless media proxy is explicitly enabled', async () => {
    vi.stubEnv('HAPPY_SCRIBE_MEDIA_PROXY_ENABLED', 'false');
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ success: false });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('rejects an oversized MP3 import request before any provider calls', async () => {
    const oversized = new NextRequest('http://localhost/api/admin/happyscribe/media', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: transcriptionId, proof: validProof(), padding: 'x'.repeat(9 * 1024),
      }),
    });
    const response = await POST(oversized);
    expect(response.status).toBe(413);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect((await response.json()).error).toContain('demasiado grande');
  });

  it('returns a safe error for malformed MP3 JSON without contacting the provider', async () => {
    const invalid = new NextRequest('http://localhost/api/admin/happyscribe/media', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{ "proof": "SYNTHETIC_PRIVATE_DATA"',
    });
    const response = await POST(invalid);
    expect(response.status).toBe(400);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(JSON.stringify(await response.json())).not.toContain('SYNTHETIC_PRIVATE_DATA');
  });

  it('rejects oversized MP3 detail JSON and cancels its stream before export', async () => {
    const cancel = vi.fn();
    mocks.fetch.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ cancel }), {
      headers: { 'Content-Length': String(HAPPY_SCRIBE_LIST_MAX_BYTES + 1) },
    }));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect((await response.json()).error).toContain('demasiado grandes');
  });

  it('rejects oversized MP3 export JSON without downloading any media', async () => {
    const cancel = vi.fn();
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ state: 'automatic_done' }))
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array(HAPPY_SCRIBE_PROBE_MAX_BYTES + 1)); },
        cancel,
      })));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect((await response.json()).error).toContain('demasiado grandes');
  });

  it('cancels rejected MP3 transcription detail responses and preserves 404', async () => {
    const cancel = vi.fn();
    mocks.fetch.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ cancel }), {
      status: 404,
    }));
    const response = await POST(request());
    expect(response.status).toBe(404);
    expect(cancel).toHaveBeenCalledOnce();
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });

  it('cancels rejected MP3 export-creation responses and preserves 502', async () => {
    const cancel = vi.fn(async () => { throw new Error('SYNTHETIC_PROVIDER_ERROR'); });
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ state: 'automatic_done' }))
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ cancel }), {
        status: 503,
      }));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(await response.json())).not.toContain('SYNTHETIC_PROVIDER_ERROR');
  });

  it('streams a completed transcription MP3 without exposing its signed URL', async () => {
    const audio = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00]);
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ state: 'automatic_done' }))
      .mockResolvedValueOnce(Response.json({
        state: 'ready', download_link: 'https://media.happyscribe.com/audio.mp3?signature=secret',
      }))
      .mockResolvedValueOnce(new Response(audio, {
        headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(audio.byteLength) },
      }));

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.headers.get('Content-Disposition')).toContain('happyscribe-audio.mp3');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(audio);
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
    expect(response.headers.get('Content-Disposition')).not.toContain('signature=secret');
  });

  it.each(['text/html; charset=utf-8', 'text/markdown', 'application/json', 'application/problem+json'])(
    'rejects a provider %s document before streaming private content as audio',
    async (contentType) => {
      const cancel = vi.fn();
      const upstream = new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('Synthetic private provider error'));
        },
        cancel,
      }), { status: 200, headers: { 'Content-Type': contentType } });
      mocks.fetch
        .mockResolvedValueOnce(Response.json({ state: 'automatic_done' }))
        .mockResolvedValueOnce(Response.json({
          state: 'ready',
          download_link: 'https://media.happyscribe.com/private.mp3?token=SYNTHETIC_SIGNED_URL',
        }))
        .mockResolvedValueOnce(upstream);

      const response = await POST(request());
      expect(response.status).toBe(502);
      const body = await response.json();
      expect(body).toMatchObject({ success: false });
      expect(body.error).toContain('en lugar de audio MP3');
      expect(JSON.stringify(body)).not.toContain('Synthetic private provider error');
      expect(JSON.stringify(body)).not.toContain('SYNTHETIC_SIGNED_URL');
      expect(cancel).toHaveBeenCalledOnce();
      expect(mocks.fetch).toHaveBeenCalledTimes(3);
    },
  );

  it('accepts a generic binary CDN type for a provider MP3', async () => {
    const audio = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00]);
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ state: 'automatic_done' }))
      .mockResolvedValueOnce(Response.json({
        state: 'ready', download_link: 'https://media.happyscribe.com/export.mp3',
      }))
      .mockResolvedValueOnce(new Response(audio, {
        headers: { 'Content-Type': 'application/octet-stream' },
      }));
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(audio);
    expect(response.headers.get('Content-Type')).toBe('audio/mpeg');
  });

  it('propagates a cancelled administrator request to the upstream media transfer', async () => {
    const controller = new AbortController();
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ state: 'automatic_done' }))
      .mockResolvedValueOnce(Response.json({
        state: 'ready', download_link: 'https://media.happyscribe.com/audio.mp3',
      }))
      .mockResolvedValueOnce(new Response(new Uint8Array([0x49, 0x44, 0x33]), {
        headers: { 'Content-Type': 'audio/mpeg' },
      }));

    const response = await POST(request(controller.signal));
    expect(response.status).toBe(200);
    const upstreamSignal = (mocks.fetch.mock.calls[2][1] as RequestInit).signal as AbortSignal;
    expect(upstreamSignal).toBeDefined();
    expect(upstreamSignal.aborted).toBe(false);
    controller.abort();
    expect(upstreamSignal.aborted).toBe(true);
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
  });

  it('does not export locked or unfinished audio', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ state: 'locked' }));

    const response = await POST(request());

    expect(response.status).toBe(409);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects non-admins before calling HappyScribe', async () => {
    mocks.validateAction.mockResolvedValueOnce({ error: 'Forbidden' });

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('rejects unsafe provider destinations', async () => {
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ state: 'automatic_done' }))
      .mockResolvedValueOnce(Response.json({
        state: 'ready', download_link: 'http://127.0.0.1/private.mp3',
      }));

    const response = await POST(request());

    expect(response.status).toBe(502);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
  it('cancels the provider stream immediately if the MP3 exceeds the direct-import limit', async () => {
    const cancel = vi.fn();
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ state: 'automatic_done' }))
      .mockResolvedValueOnce(Response.json({
        state: 'ready', download_link: 'https://media.happyscribe.com/audio.mp3',
      }))
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ cancel }), {
        headers: { 'Content-Length': String(250 * 1024 * 1024 + 1) },
      }));

    const response = await POST(request());

    expect(response.status).toBe(413);
    expect(cancel).toHaveBeenCalledOnce();
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
  });

  it('preserves the size-limit response even when provider cancellation throws', async () => {
    const cancel = vi.fn(async () => { throw new Error('provider disconnected'); });
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ state: 'automatic_done' }))
      .mockResolvedValueOnce(Response.json({
        state: 'ready', download_link: 'https://media.happyscribe.com/audio.mp3',
      }))
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ cancel }), {
        headers: { 'Content-Length': String(250 * 1024 * 1024 + 1) },
      }));

    const response = await POST(request());
    expect(response.status).toBe(413);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('closes rejected upstream media without exposing its signed download URL', async () => {
    const cancel = vi.fn();
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ state: 'automatic_done' }))
      .mockResolvedValueOnce(Response.json({
        state: 'ready', download_link: 'https://media.happyscribe.com/audio.mp3?signature=private',
      }))
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ cancel }), {
        status: 502,
      }));

    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
    expect(JSON.stringify(await response.json())).not.toContain('signature=private');
  });

  it('rejects an interpreter Bearer paired with an admin cookie before rate limiting or provider calls', async () => {
    mocks.actorFromBearer.mockResolvedValue({ userId: 'other-user', role: 'interpreter' });
    const mixedRequest = new NextRequest('http://localhost/api/admin/happyscribe/media', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer interpreter-token' },
      body: JSON.stringify({ id: transcriptionId, proof: validProof() }),
    });

    const response = await POST(mixedRequest);

    expect(response.status).toBe(403);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.headers.get('Vary')).toContain('Authorization');
    expect(mocks.actorFromBearer).toHaveBeenCalledOnce();
    expect(mocks.applyRateLimit).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('rejects a media ID without a listing-issued proof before provider network calls', async () => {
    const unverified = new NextRequest('http://localhost/api/admin/happyscribe/media', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: transcriptionId }),
    });
    const response = await POST(unverified);
    expect(response.status).toBe(403);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('rejects an import proof from another organization', async () => {
    const crossOrg = issueHappyScribeImportProof({
      id: transcriptionId, organizationId: '999999', userId, token: process.env.HAPPY_SCRIBE_API_TOKEN || '',
    });
    const req = new NextRequest('http://localhost/api/admin/happyscribe/media', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: transcriptionId, proof: crossOrg }),
    });
    const response = await POST(req);
    expect(response.status).toBe(403);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('fails closed when stored provider settings cannot be read or decrypted', async () => {
    vi.mocked(getHappyScribeSettings).mockRejectedValueOnce(new Error('synthetic unavailable credentials'));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect((await response.json()).error).toContain('configuración');
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

});
