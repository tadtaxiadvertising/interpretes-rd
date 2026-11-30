// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getPool: vi.fn(),
  workerEnabled: vi.fn(),
  fragmentEnabled: vi.fn(),
  run: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({ getRawPool: m.getPool }));
vi.mock('@/lib/transcription/service-worker', () => ({
  serviceWorkerEnabled: m.workerEnabled,
  runOneServiceTranscriptionJob: m.run,
}));
vi.mock('@/lib/transcription/fragment-processor', () => ({
  fragmentProcessingEnabled: m.fragmentEnabled,
}));

import { POST } from './route';

const secret = 'b2'.repeat(32);
const pool = { query: vi.fn() };

function request(authorization?: string) {
  const headers = new Headers();
  if (authorization) headers.set('authorization', authorization);
  return new Request('https://app.example/api/cron/transcription-worker', {
    method: 'POST',
    headers,
  });
}

describe('transcription worker scheduler route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('TRANSCRIPTION_WORKER_CRON_SECRET', secret);
    m.workerEnabled.mockReturnValue(true);
    m.fragmentEnabled.mockReturnValue(true);
    m.getPool.mockReturnValue(pool);
    m.run.mockResolvedValue('idle');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('rejects missing, malformed and incorrect credentials before touching the queue', async () => {
    for (const header of [
      undefined,
      secret,
      `bearer ${secret}`,
      `Bearer ${'c3'.repeat(32)}`,
    ]) {
      const res = await POST(request(header));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ status: 'unauthorized' });
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('vary')).toBe('Authorization');
    }
    expect(m.getPool).not.toHaveBeenCalled();
    expect(m.run).not.toHaveBeenCalled();
  });

  it('fails closed when the scheduler secret is not configured', async () => {
    vi.stubEnv('TRANSCRIPTION_WORKER_CRON_SECRET', '');
    const res = await POST(request(`Bearer ${secret}`));
    expect(res.status).toBe(401);
    expect(m.run).not.toHaveBeenCalled();
  });

  it('returns 503 without claiming work when the worker flags are off', async () => {
    m.workerEnabled.mockReturnValue(false);
    let res = await POST(request(`Bearer ${secret}`));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'disabled' });

    m.workerEnabled.mockReturnValue(true);
    m.fragmentEnabled.mockReturnValue(false);
    res = await POST(request(`Bearer ${secret}`));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'disabled' });

    expect(m.getPool).not.toHaveBeenCalled();
    expect(m.run).not.toHaveBeenCalled();
  });

  it.each([
    'idle',
    'completed',
    'deferred',
    'review_required',
    'failed',
    'lease_lost',
  ] as const)('reports the durable %s outcome as a successful invocation', async (outcome) => {
    m.run.mockResolvedValue(outcome);
    const res = await POST(request(`Bearer ${secret}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: outcome });
    expect(m.run).toHaveBeenCalledTimes(1);
    expect(m.run).toHaveBeenCalledWith(pool, expect.any(AbortSignal), process.env);
  });

  it('returns 503 when the worker disables itself between the check and the claim', async () => {
    m.run.mockResolvedValue('disabled');
    const res = await POST(request(`Bearer ${secret}`));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'disabled' });
  });

  it('does not stack overlapping scheduler invocations in one process', async () => {
    let release!: (value: string) => void;
    m.run.mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve; }));
    const first = POST(request(`Bearer ${secret}`));
    try {
      const second = await POST(request(`Bearer ${secret}`));
      expect(second.status).toBe(429);
      expect(await second.json()).toEqual({ status: 'busy' });
      expect(second.headers.get('retry-after')).toBe('60');
      expect(m.run).toHaveBeenCalledTimes(1);
    } finally {
      release('idle');
      await first.catch(() => undefined);
    }
  });

  it('never leaks internal failures to the scheduler', async () => {
    m.run.mockRejectedValue(new Error('provider-token-and-source-id'));
    const res = await POST(request(`Bearer ${secret}`));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({ status: 'unavailable' });
    expect(JSON.stringify(body)).not.toContain('provider-token');
  });
});
