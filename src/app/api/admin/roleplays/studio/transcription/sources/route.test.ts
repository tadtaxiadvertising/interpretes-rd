// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth/actions', () => ({ validateAction: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({ actorFromBearer: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ getRawPool: vi.fn(() => ({})) }));
vi.mock('@/lib/security/rate-limit', () => ({
  applyRateLimit: vi.fn(),
  RATE_LIMITS: { audioUpload: { maxRequests: 10, windowMs: 60_000, keyPrefix: 'audio' } },
}));
vi.mock(import('@/lib/roleplay-studio/bounded-multipart'), async importOriginal => ({
  ...await importOriginal(),
  readBoundedMultipartFormData: vi.fn(),
}));
vi.mock(import('@/lib/transcription/private-source'), async importOriginal => ({
  ...await importOriginal(),
  createStudioSourceStorage: vi.fn(),
}));
vi.mock('@/lib/transcription/private-source-upload', () => ({ uploadPrivateStudioSource: vi.fn() }));

import { POST } from './route';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/security/rate-limit';
import { MultipartBodyTooLargeError, readBoundedMultipartFormData } from '@/lib/roleplay-studio/bounded-multipart';
import { createStudioSourceStorage } from '@/lib/transcription/private-source';
import { uploadPrivateStudioSource } from '@/lib/transcription/private-source-upload';
import { TranscriptionError } from '@/lib/transcription/groq';

const origin = 'https://studio.example.test';
const flags = {
  TRANSCRIPTION_ENABLED: 'true',
  TRANSCRIPTION_PRIVATE_SOURCE_ENABLED: 'true',
  TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED: 'true',
  TRANSCRIPTION_STORAGE_APPROVED: 'true',
};

function request(file: File | null = new File([new Uint8Array([1, 2, 3, 4])], 'synthetic.wav', { type: 'audio/wav' })) {
  const form = new FormData();
  if (file) form.append('audio', file);
  return new NextRequest(`${origin}/api/admin/roleplays/studio/transcription/sources`, {
    method: 'POST',
    headers: { origin, 'x-transcription-consent': 'synthetic-only' },
    body: form,
  });
}

describe('Studio private source upload endpoint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('FRONTEND_ORIGIN', origin);
    for (const [name, value] of Object.entries(flags)) vi.stubEnv(name, value);
    vi.stubEnv('TRANSCRIPTION_STORAGE_MAINTENANCE', 'false');
    vi.mocked(validateAction).mockResolvedValue({ user: { userId: 'admin-1', role: 'admin' } } as never);
    vi.mocked(applyRateLimit).mockReturnValue({ success: true } as never);
    vi.mocked(readBoundedMultipartFormData).mockImplementation(async req => await req.formData());
    vi.mocked(createStudioSourceStorage).mockReturnValue({
      storage: { getBucket: vi.fn(), from: vi.fn() },
      projectUrl: 'https://project.example.test',
    } as never);
    vi.mocked(uploadPrivateStudioSource).mockResolvedValue({ id: 'source-1', status: 'READY' } as never);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('rejects non-admin sessions before rate limiting or storage access', async () => {
    vi.mocked(validateAction).mockResolvedValue({ error: 'Forbidden', code: 'UNAUTHORIZED' });
    const result = await POST(request() as never);
    expect(result.status).toBe(403);
    expect(applyRateLimit).not.toHaveBeenCalled();
    expect(uploadPrivateStudioSource).not.toHaveBeenCalled();
  });

  it('rejects a bearer that does not match the admin session', async () => {
    vi.mocked(actorFromBearer).mockResolvedValue({ userId: 'other-admin', role: 'admin' } as never);
    const req = request();
    req.headers.set('authorization', 'Bearer fixture-token');
    expect((await POST(req as never)).status).toBe(403);
    expect(uploadPrivateStudioSource).not.toHaveBeenCalled();
  });

  it('fails closed when flags are disabled or maintenance is active', async () => {
    vi.stubEnv('TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED', 'false');
    expect((await POST(request() as never)).status).toBe(503);
    vi.stubEnv('TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED', 'true');
    vi.stubEnv('TRANSCRIPTION_STORAGE_MAINTENANCE', 'true');
    expect((await POST(request() as never)).status).toBe(503);
    expect(readBoundedMultipartFormData).not.toHaveBeenCalled();
  });

  it.each([
    ['origin', 'x-transcription-consent', 'https://other.example.test', 'synthetic-only'],
    ['consent', 'x-transcription-consent', origin, ''],
  ])('rejects missing or invalid %s', async (_label, header, headerOrigin, consent) => {
    const req = request();
    req.headers.set('origin', headerOrigin);
    if (consent) req.headers.set(header, consent);
    else req.headers.delete(header);
    expect((await POST(req as never)).status).toBe(403);
    expect(uploadPrivateStudioSource).not.toHaveBeenCalled();
  });

  it('rate-limits uploads before reading the body', async () => {
    vi.mocked(applyRateLimit).mockReturnValue({ success: false } as never);
    const req = request();
    const parsed = vi.spyOn(req, 'formData');
    expect((await POST(req as never)).status).toBe(429);
    expect(readBoundedMultipartFormData).not.toHaveBeenCalled();
    expect(uploadPrivateStudioSource).not.toHaveBeenCalled();
    expect(parsed).not.toHaveBeenCalled();
  });

  it('rejects absent or unsupported audio before storage access', async () => {
    expect((await POST(request(null) as never)).status).toBe(400);
    expect((await POST(request(new File(['x'], 'note.txt', { type: 'text/plain' })) as never)).status).toBe(400);
    expect(createStudioSourceStorage).not.toHaveBeenCalled();
    expect(uploadPrivateStudioSource).not.toHaveBeenCalled();
  });

  it('stages a server-named source without returning storage URLs', async () => {
    const result = await POST(request() as never);
    expect(result.status).toBe(200);
    expect(result.headers.get('Cache-Control')).toBe('private, no-store');
    const body = await result.json();
    expect(body).toEqual({ success: true, id: 'source-1', status: 'READY' });
    expect(JSON.stringify(body)).not.toMatch(/signed|https:\/\//i);
    const [db, storage, projectUrl, actor, input, env] = vi.mocked(uploadPrivateStudioSource).mock.calls[0];
    expect(db).toEqual({});
    expect(storage).toBeDefined();
    expect(projectUrl).toBe('https://project.example.test');
    expect(actor).toEqual({ userId: 'admin-1', role: 'admin' });
    expect(input.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(input.format).toBe('wav');
    expect(input.syntheticConfirmed).toBe(true);
    expect(env).toBe(process.env);
  });

  it('maps oversized bodies and exhausted reservations to explicit states', async () => {
    vi.mocked(readBoundedMultipartFormData).mockRejectedValueOnce(new MultipartBodyTooLargeError());
    expect((await POST(request() as never)).status).toBe(413);
    vi.mocked(uploadPrivateStudioSource).mockRejectedValueOnce(new TranscriptionError('storage_reservation_denied'));
    expect((await POST(request() as never)).status).toBe(409);
  });

  it('prevents overlapping uploads for the same administrator', async () => {
    let finish!: (value: { id: string; status: 'READY' }) => void;
    vi.mocked(uploadPrivateStudioSource).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = POST(request() as never);
    await vi.waitFor(() => expect(uploadPrivateStudioSource).toHaveBeenCalledTimes(1));
    expect((await POST(request() as never)).status).toBe(409);
    finish({ id: 'source-1', status: 'READY' });
    expect((await first).status).toBe(200);
    expect((await POST(request() as never)).status).toBe(200);
  });
});
