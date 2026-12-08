// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { probeHappyScribeRotationCandidate } from './happyscribe-candidate-probe';
import { HAPPY_SCRIBE_PROBE_MAX_BYTES } from './happyscribe-probe';

const token = 'SYNTHETIC_CANDIDATE_TOKEN_NOT_REAL';
const input = { token, organizationId: '123456' };
describe('staged candidate credential verification', () => {
  it('uses one fixed read-only request, with no redirects and no persistence authorization', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [
      { name: 'SYNTHETIC_PRIVATE_TITLE' },
    ] }));
    const out = await probeHappyScribeRotationCandidate(input, fetcher);
    expect(out).toEqual({ status: 'LISTING_ACCEPTED', activationAuthorized: false });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toBe('https://www.happyscribe.com/api/v1/transcriptions?organization_id=123456&page=0&per_page=1');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.stringify(out)).not.toMatch(/SYNTHETIC|123456/);
  });
  it('rejects invalid input without contacting any provider', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const args of [
      { ...input, token: '' }, { ...input, token: token + '\n' },
      { ...input, token: 'abc def ghi' }, { ...input, token: 'x'.repeat(2049) },
      { ...input, organizationId: '123\n' }, { ...input, organizationId: '1&per_page=50' },
      { ...input, organizationId: '1'.repeat(31) },
    ]) expect(await probeHappyScribeRotationCandidate(args, fetcher)).toEqual({
      status: 'INVALID_INPUT', activationAuthorized: false,
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('classifies provider rejection and cancels unused bodies without retries', async () => {
    for (const [status, code] of [[401, 'ACCESS_DENIED'], [403, 'ACCESS_DENIED'],
      [429, 'RATE_LIMITED'], [500, 'UPSTREAM_UNAVAILABLE'], [302, 'UPSTREAM_UNAVAILABLE']] as const) {
      const cancel = vi.fn();
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(
        new ReadableStream({ cancel }), { status },
      ));
      expect(await probeHappyScribeRotationCandidate(input, fetcher)).toEqual({
        status: code, activationAuthorized: false,
      });
      expect(cancel).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledOnce();
    }
  });
  it('rejects malformed or oversized successful responses and redirects', async () => {
    const cancel = vi.fn();
    const redirected = Response.json({ results: [] });
    Object.defineProperty(redirected, 'redirected', { value: true });
    for (const response of [
      new Response('<html>not JSON</html>'), Response.json({ data: [] }),
      new Response(new ReadableStream({ cancel }), { headers: {
        'content-length': String(HAPPY_SCRIBE_PROBE_MAX_BYTES + 1),
      } }), redirected,
    ]) {
      expect(await probeHappyScribeRotationCandidate(input, vi.fn<typeof fetch>().mockResolvedValue(response)))
        .toEqual({ status: 'INVALID_RESPONSE', activationAuthorized: false });
    }
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('does not disclose transport exceptions or provider payloads', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error(token + ' synthetic private detail'));
    const out = await probeHappyScribeRotationCandidate(input, fetcher);
    expect(out).toEqual({ status: 'UPSTREAM_UNAVAILABLE', activationAuthorized: false });
    expect(JSON.stringify(out)).not.toContain(token);
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
