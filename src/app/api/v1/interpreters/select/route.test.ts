// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  guard: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock('@/lib/api-auth', () => ({ guardApiAuth: m.guard }));
vi.mock('@/lib/prisma', () => ({
  default: { interpreter: { findMany: m.findMany } },
}));

import { GET } from './route';

function request(headers?: HeadersInit) {
  return new Request('https://interpretes.example/api/v1/interpreters/select', { headers });
}

function expectPrivate(response: Response) {
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  const vary = response.headers.get('Vary')?.toLowerCase().split(',').map((value) => value.trim());
  for (const field of ['authorization', 'cookie', 'origin']) {
    expect(vary).toContain(field);
  }
}

describe('interpreter selection administrative privacy', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.guard.mockResolvedValue(null);
    m.findMany.mockResolvedValue([{ id: 7, name: 'Synthetic Interpreter' }]);
  });

  it.each([401, 403])('preserves guard denial %i before directory lookup and disables caching', async (status) => {
    const body = { error: 'Denied' };
    m.guard.mockResolvedValueOnce(Response.json(body, {
      status, headers: { Vary: 'Accept-Encoding', 'Cache-Control': 'public, max-age=60' },
    }));
    const req = request({ Authorization: 'Bearer synthetic-invalid', Cookie: 'synthetic=session' });
    const response = await GET(req);
    expect(m.guard).toHaveBeenCalledWith(req, 'admin');
    expect(m.findMany).not.toHaveBeenCalled();
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual(body);
    expectPrivate(response);
    expect(response.headers.get('Vary')).toContain('Accept-Encoding');
  });

  it('preserves the ordered id/name array and marks it private', async () => {
    const req = request();
    const response = await GET(req);
    expect(m.guard).toHaveBeenCalledWith(req, 'admin');
    expect(m.findMany).toHaveBeenCalledTimes(1);
    expect(m.findMany).toHaveBeenCalledWith({
      select: { id: true, name: true }, orderBy: { name: 'asc' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ id: 7, name: 'Synthetic Interpreter' }]);
    expectPrivate(response);
  });

  it('keeps an empty directory response private', async () => {
    m.findMany.mockResolvedValueOnce([]);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
    expectPrivate(response);
  });

  it.each(['guard', 'findMany'] as const)('preserves generic 500 without leaking %s error details', async (stage) => {
    m[stage].mockRejectedValueOnce(new Error('Synthetic confidential database diagnostic'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await GET(request());
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual([]);
      expectPrivate(response);
      expect(log).toHaveBeenCalledWith('Error fetching interpreters for select:', 'Error');
      expect(JSON.stringify(log.mock.calls)).not.toContain('Synthetic confidential database diagnostic');
      if (stage === 'guard') expect(m.findMany).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
