// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ createClient: vi.fn(), bucket: vi.fn(), sign: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: m.createClient }));
vi.mock('@/lib/prisma', () => ({ default: {} }));

import { createAbortableAdminStorage } from '@/lib/supabase/admin';
import { readVerifiedDocumentBytes } from '../documents';

const origin = 'https://storage.example';
const bytes = new Uint8Array([1, 2, 3, 4]);
const digest = createHash('sha256').update(bytes).digest('hex');
let scopedFetch: typeof fetch;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', origin);
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'synthetic-test-key');
  m.createClient.mockImplementation((_url, _key, options) => {
    scopedFetch = options.global.fetch;
    return { storage: { getBucket: m.bucket, from: () => ({ createSignedUrl: m.sign }) } };
  });
  m.bucket.mockResolvedValue({ data: { public: false }, error: null });
  m.sign.mockResolvedValue({ data: { signedUrl: origin + '/signed' }, error: null });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes)));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function waitForAbort(_input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) return reject(new Error('Missing abort signal'));
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

describe('bounded verified Storage reads', () => {
  it('uses a separate client, restricts origin and redirects and propagates abort', async () => {
    const controller = new AbortController();
    createAbortableAdminStorage(controller.signal);
    await scopedFetch(origin + '/storage/v1/bucket/recruitment-documents');
    expect(fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      signal: controller.signal, cache: 'no-store', redirect: 'error',
    }));
    expect(() => scopedFetch('https://other.example/private')).toThrow();
    controller.abort();
    expect(() => scopedFetch(origin + '/storage/v1/bucket')).toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['bucket', 'signing', 'download'])('cancels stalled %s and recovers the reading slot', async stage => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(waitForAbort));
    if (stage === 'bucket') m.bucket.mockImplementationOnce(() => scopedFetch(origin + '/bucket'));
    if (stage === 'signing') m.sign.mockImplementationOnce(() => scopedFetch(origin + '/sign'));
    const pending = readVerifiedDocumentBytes('app/identity/fixture.pdf', bytes.length, digest);
    await vi.advanceTimersByTimeAsync(8000);
    expect(await pending).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    const signal = vi.mocked(fetch).mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(true);
    if (stage === 'bucket') expect(m.sign).not.toHaveBeenCalled();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes)));
    expect(new Uint8Array((await readVerifiedDocumentBytes('app/identity/fixture.pdf', bytes.length, digest))!)).toEqual(bytes);
    expect(m.sign).toHaveBeenLastCalledWith('app/identity/fixture.pdf', 30);
  });

  it('combines SDK and operation cancellation', async () => {
    const operation = new AbortController();
    const sdk = new AbortController();
    createAbortableAdminStorage(operation.signal);
    vi.stubGlobal('fetch', vi.fn(waitForAbort));
    const pending = scopedFetch(origin + '/sign', { signal: sdk.signal });
    const rejection = expect(pending).rejects.toBeDefined();
    sdk.abort();
    await rejection;
    expect(operation.signal.aborted).toBe(false);
  });

  it('does not allocate another buffer when both reading slots are occupied', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(waitForAbort));
    const first = readVerifiedDocumentBytes('app/identity/fixture.pdf', bytes.length, digest);
    const second = readVerifiedDocumentBytes('app/identity/fixture.pdf', bytes.length, digest);
    expect(await readVerifiedDocumentBytes('app/identity/fixture.pdf', bytes.length, digest)).toBeNull();
    expect(m.createClient).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(8000);
    expect(await Promise.all([first, second])).toEqual([null, null]);
  });

  it('cancels the body of an unsuccessful provider response', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 503 })));
    expect(await readVerifiedDocumentBytes('app/identity/fixture.pdf', bytes.length, digest)).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
  });
});
