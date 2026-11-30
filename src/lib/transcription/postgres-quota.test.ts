// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { createPostgresTranscriptionQuota, GROQ_QUOTA_MAX } from './postgres-quota';

function fakePool(rows: unknown[] = [{reserved:1}], failAt?: string) {
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    void params;
    if (failAt && sql.startsWith(failAt)) throw new Error('private db details');
    return { rows: sql.startsWith('WITH usage') ? rows : [] };
  });
  const release = vi.fn();
  const connect = vi.fn(async () => ({query,release}) as unknown as PoolClient);
  return { query, release, connect };
}
describe('Postgres quota ledger', () => {
  it('locks before checking the rolling budget and commits before returning', async () => {
    const pool = fakePool();
    expect(await createPostgresTranscriptionQuota(pool).reserve({provider:'groq',audioSeconds:10})).toBe(true);
    const statements = pool.query.mock.calls.map(([sql]) => sql);
    expect(statements[0]).toBe('BEGIN ISOLATION LEVEL READ COMMITTED');
    expect(statements[3]).toContain('pg_advisory_xact_lock');
    expect(statements[4]).toContain('WITH usage');
    expect(pool.query.mock.calls[4][1]).toEqual(['groq',10,6480,25920,18,1800]);
    expect(statements[5]).toBe('COMMIT');
    expect(pool.release).toHaveBeenCalledWith(false);
  });
  it('denies exhausted quota and honors lower budgets', async () => {
    const pool = fakePool([]);
    const quota = createPostgresTranscriptionQuota(pool,{...GROQ_QUOTA_MAX,requestsPerMinute:1});
    expect(await quota.reserve({provider:'groq',audioSeconds:10})).toBe(false);
    expect(pool.query.mock.calls[4][1]).toEqual(['groq',10,6480,25920,1,1800]);
  });
  it('rejects unknown providers, invalid duration and inflated budgets before connecting', async () => {
    const pool = fakePool();
    expect(() => createPostgresTranscriptionQuota(pool,{...GROQ_QUOTA_MAX,requestsPerMinute:19})).toThrow('invalid_quota_configuration');
    const quota = createPostgresTranscriptionQuota(pool);
    await expect(quota.reserve({provider:'other',audioSeconds:10})).rejects.toMatchObject({code:'invalid_quota_reservation'});
    await expect(quota.reserve({provider:'groq',audioSeconds:NaN})).rejects.toMatchObject({code:'invalid_quota_reservation'});
    expect(pool.connect).not.toHaveBeenCalled();
  });
  it.each(['SELECT pg_advisory','WITH usage','COMMIT'])('fails closed at %s without leaking database errors', async (failure) => {
    const pool = fakePool([],failure);
    await expect(createPostgresTranscriptionQuota(pool).reserve({provider:'groq',audioSeconds:10})).rejects.toMatchObject({code:'quota_ledger_unavailable',message:'quota_ledger_unavailable'});
    expect(pool.query).toHaveBeenCalledWith('ROLLBACK');
    expect(pool.release).toHaveBeenCalledWith(false);
  });
});
