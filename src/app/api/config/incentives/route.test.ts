// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  guard: vi.fn(),
  findMany: vi.fn(),
  outsideUpsert: vi.fn(),
  upsert: vi.fn(),
  transaction: vi.fn(),
  lock: vi.fn(),
  readFinal: vi.fn(),
}));

vi.mock('@/lib/api-auth', () => ({ guardApiAuth: m.guard }));
vi.mock('@/lib/prisma', () => ({
  default: {
    systemConfig: { findMany: m.findMany, upsert: m.outsideUpsert },
    $transaction: m.transaction,
  },
}));

import { GET, POST } from './route';

const url = 'https://interpretes.example/api/config/incentives';
const tiers = [
  { tierNumber: 2, hours: 150, bonus: 100 },
  { tierNumber: 1, hours: 100, bonus: 50 },
];
type RecordFixture = { key: string; value: string; description?: string };
type UpsertFixture = { where: { key: string }; create: RecordFixture; update: Omit<RecordFixture, 'key'> };

function post(body: unknown = { tiers }) {
  return new Request(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function expectPrivate(response: Response) {
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  const vary = response.headers.get('Vary')?.toLowerCase().split(',').map(value => value.trim());
  for (const field of ['authorization', 'cookie', 'origin']) expect(vary).toContain(field);
}

describe('incentive configuration atomic administrative batch', () => {
  let committed: Map<string, RecordFixture>;
  let staged: Map<string, RecordFixture>;

  beforeEach(() => {
    vi.resetAllMocks();
    committed = new Map([
      ['tier1_hours', { key: 'tier1_hours', value: '80' }],
      ['tier1_bonus', { key: 'tier1_bonus', value: '40' }],
      ['tier2_hours', { key: 'tier2_hours', value: '120' }],
      ['tier2_bonus', { key: 'tier2_bonus', value: '90' }],
      ['tier3_hours', { key: 'tier3_hours', value: '200' }],
      ['tier3_bonus', { key: 'tier3_bonus', value: '200' }],
    ]);
    m.guard.mockResolvedValue(null);
    m.findMany.mockResolvedValue([...committed.values()]);
    m.upsert.mockImplementation(async (args: UpsertFixture) => {
      const previous = staged.get(args.where.key);
      const row = previous ? { ...previous, ...args.update } : args.create;
      staged.set(args.where.key, row);
      return row;
    });
    // Simulated transactional visibility, not a real PostgreSQL test:
    // callback failure must never publish staged writes.
    m.lock.mockResolvedValue(0);
    m.readFinal.mockImplementation(async () => [...staged.values()]);
    m.transaction.mockImplementation(async (callback: (tx: { systemConfig: { upsert: typeof m.upsert; findMany: typeof m.readFinal }; $executeRaw: typeof m.lock }) => Promise<unknown>) => {
      staged = new Map(committed);
      const result = await callback({ systemConfig: { upsert: m.upsert, findMany: m.readFinal }, $executeRaw: m.lock });
      committed = staged;
      return result;
    });
  });

  it.each([401, 403])('denies POST %i before parsing or writing', async (status) => {
    m.guard.mockResolvedValueOnce(Response.json({ error: 'Denied' }, { status }));
    const request = post();
    const parse = vi.spyOn(request, 'json');
    const response = await POST(request);
    expect(response.status).toBe(status);
    expectPrivate(response);
    expect(m.guard).toHaveBeenCalledWith(request, 'admin');
    expect(parse).not.toHaveBeenCalled();
    expect(m.transaction).not.toHaveBeenCalled();
    expect(m.outsideUpsert).not.toHaveBeenCalled();
  });

  it.each([
    { tiers: [] },
    { tiers: [{ tierNumber: 0, hours: 10, bonus: 5 }] },
    { tiers: [{ tierNumber: 1, hours: -1, bonus: 5 }] },
    { tiers: [{ tierNumber: 1, hours: 10, bonus: -5 }] },
    { tiers: [tiers[0], { ...tiers[0], bonus: 20 }] },
    { tiers: [tiers[0], tiers[0]] },
  ])('rejects invalid or repeated tiers before transaction: %j', async (body) => {
    const response = await POST(post(body));
    expect(response.status).toBe(400);
    expectPrivate(response);
    expect(m.transaction).not.toHaveBeenCalled();
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.outsideUpsert).not.toHaveBeenCalled();
  });

  it('saves all pairs in one transaction, locks in stable order, and returns caller order', async () => {
    const response = await POST(post());
    expect(response.status).toBe(200);
    expectPrivate(response);
    expect(m.transaction).toHaveBeenCalledTimes(1);
    expect(m.outsideUpsert).not.toHaveBeenCalled();
    expect(m.upsert.mock.calls.map(call => call[0].where.key)).toEqual([
      'tier1_hours', 'tier1_bonus', 'tier2_hours', 'tier2_bonus',
    ]);
    expect(await response.json()).toEqual({
      success: true, message: '2 tier(s) saved successfully',
      results: [
        { hoursRecord: committed.get('tier2_hours'), bonusRecord: committed.get('tier2_bonus') },
        { hoursRecord: committed.get('tier1_hours'), bonusRecord: committed.get('tier1_bonus') },
      ],
    });
    expect([...committed.values()].map(row => row.value)).toEqual(['100', '50', '150', '100', '200', '200']);
    expect(m.lock).toHaveBeenCalledTimes(1);
    expect(m.readFinal).toHaveBeenCalledTimes(1);
    expect(m.lock.mock.invocationCallOrder[0]).toBeLessThan(m.upsert.mock.invocationCallOrder[0]);
    expect(m.readFinal.mock.invocationCallOrder[0]).toBeGreaterThan(m.upsert.mock.invocationCallOrder[3]);
  });

  it.each([2, 4])('does not report success or publish staged writes when upsert %i fails', async (failureAt) => {
    const before = [...committed.entries()];
    const original = m.upsert.getMockImplementation()!;
    let calls = 0;
    m.upsert.mockImplementation(async (args: UpsertFixture) => {
      if (++calls === failureAt) throw new Error('Synthetic confidential database diagnostic');
      return original(args);
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await POST(post());
      expect(response.status).toBe(500);
      expectPrivate(response);
      expect(await response.json()).toEqual({ success: false, error: 'Failed to save incentive config' });
      expect(m.transaction).toHaveBeenCalledTimes(1);
      expect(m.outsideUpsert).not.toHaveBeenCalled();
      expect(m.upsert).toHaveBeenCalledTimes(failureAt);
      expect([...committed.entries()]).toEqual(before);
      expect(log).toHaveBeenCalledWith('[POST /api/config/incentives] Error:', 'Error');
      expect(JSON.stringify(log.mock.calls)).not.toContain('Synthetic confidential database diagnostic');
    } finally { log.mockRestore(); }
  });

  it('does not report success if the transaction itself fails', async () => {
    m.transaction.mockRejectedValueOnce(new Error('Synthetic commit failure'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await POST(post());
      expect(response.status).toBe(500);
      expectPrivate(response);
      expect(await response.json()).toEqual({ success: false, error: 'Failed to save incentive config' });
      expect(m.upsert).not.toHaveBeenCalled();
      expect(m.outsideUpsert).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it.each([
    [[{ tierNumber: 1, hours: 200, bonus: 100 }]],
    [[{ tierNumber: 1, hours: 150, bonus: 50 }, { tierNumber: 2, hours: 150, bonus: 75 }]],
  ])('rejects contradictory final thresholds and rolls back the entire batch: %j', async (bodyTiers) => {
    const before = [...committed.entries()];
    const response = await POST(post({ tiers: bodyTiers }));
    expect(response.status).toBe(409);
    expectPrivate(response);
    expect(await response.json()).toEqual({ success: false, error: 'Invalid incentive configuration' });
    expect([...committed.entries()]).toEqual(before);
  });

  it('rejects a final state with an untouched incomplete historical tier', async () => {
    committed.delete('tier3_hours');
    const before = [...committed.entries()];
    const response = await POST(post());
    expect(response.status).toBe(409);
    expect([...committed.entries()]).toEqual(before);
  });

  it('allows explicit repair of an incomplete canonical tier in the same batch', async () => {
    committed.delete('tier3_hours');
    const response = await POST(post({ tiers: [{ tierNumber: 3, hours: 210, bonus: 200 }] }));
    expect(response.status).toBe(200);
    expect(committed.get('tier3_hours')?.value).toBe('210');
    expect(committed.get('tier3_bonus')?.value).toBe('200');
  });

  it('allows equal thresholds only when the bonuses agree', async () => {
    const response = await POST(post({ tiers: [{ tierNumber: 1, hours: 200, bonus: 200 }] }));
    expect(response.status).toBe(200);
    expect(committed.get('tier1_hours')?.value).toBe('200');
  });

  it('preserves the authorized GET contract and privacy without writes', async () => {
    const response = await GET(new Request(url));
    expect(response.status).toBe(200);
    expectPrivate(response);
    expect(await response.json()).toMatchObject({
      success: true, tiers: { tier1: { hours: '80', bonus: '40' } },
      raw: [...committed.values()],
    });
    expect(m.transaction).not.toHaveBeenCalled();
    expect(m.upsert).not.toHaveBeenCalled();
  });
});
