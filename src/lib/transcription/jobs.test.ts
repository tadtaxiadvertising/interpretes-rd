// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { createTranscriptionJobs } from './jobs';

const id = '11111111-1111-4111-8111-111111111111';
const lease = {id,token:'22222222-2222-4222-8222-222222222222'};
const source = {kind:'roleplay_response' as const,id:'cmtestresponse123',sha256:'a'.repeat(64)};
function mockDb() {
  const query = vi.fn();
  return {query, jobs:createTranscriptionJobs({query} as unknown as Pick<Pool,'query'>)};
}
describe('private transcription job repository', () => {
  it('supports Roleplay CUID identifiers and deduplicates immutable source revisions', async () => {
    const {query,jobs} = mockDb();
    query.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{id}]});
    expect(await jobs.enqueue(source)).toBe(id);
    expect(query.mock.calls[0][0]).toContain('ON CONFLICT (source_kind,source_id,source_sha256) DO NOTHING');
    expect(query.mock.calls[0][1].slice(1)).toEqual([source.kind,source.id,source.sha256]);
  });
  it('rejects remote URLs and malformed revisions before accessing DB', async () => {
    const {query,jobs} = mockDb();
    await expect(jobs.enqueue({...source,id:'https://example.com/audio'})).rejects.toThrow('invalid_job_source');
    await expect(jobs.enqueue({...source,sha256:'x'})).rejects.toThrow('invalid_job_source');
    expect(query).not.toHaveBeenCalled();
  });
  it('claims work using skip locked and a unique lease', async () => {
    const {query,jobs} = mockDb();
    query.mockResolvedValue({rows:[]});
    expect(await jobs.claim()).toBeNull();
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE SKIP LOCKED');
    expect(query.mock.calls[0][0]).toContain("status='PREPARING'");
  });
  it('does not permit dispatch or completion after a lease is lost', async () => {
    const {query,jobs} = mockDb();
    query.mockResolvedValue({rowCount:0});
    expect(await jobs.beginDispatch(lease)).toBe(false);
    expect(await jobs.complete(lease,{provider:'groq',text:'Hola',segments:[]})).toBe(false);
    for (const [sql,params] of query.mock.calls) {
      expect(sql).toContain('lease_token=$2');
      expect(sql).toContain('lease_until>statement_timestamp()');
      expect(params.slice(0,2)).toEqual([lease.id,lease.token]);
    }
  });
  it('quarantines uncertain dispatch instead of returning it to pending', async () => {
    const {query,jobs} = mockDb();
    query.mockResolvedValue({rowCount:1});
    expect(await jobs.recoverExpired()).toBe(1);
    expect(query.mock.calls[0][0]).toContain("WHEN status='PROCESSING' THEN 'REVIEW_REQUIRED'");
    expect(await jobs.fail(lease)).toBe(true);
    expect(query.mock.calls[1][0]).toContain("WHEN status='PROCESSING' THEN 'REVIEW_REQUIRED'");
  });
  it('defers proven local quota denials without consuming a preparation attempt', async () => {
    const {query,jobs} = mockDb();
    query.mockResolvedValue({rowCount:1});
    expect(await jobs.deferLocalQuota(lease)).toBe(true);
    expect(query.mock.calls[0][0]).toContain("status='WAITING_QUOTA'");
    expect(query.mock.calls[0][0]).toContain('attempts=attempts-1');
  });
  it('restricts cancellation to pre-dispatch states', async () => {
    const {query,jobs} = mockDb();
    query.mockResolvedValue({rowCount:0});
    expect(await jobs.cancel(id)).toBe(false);
    expect(query.mock.calls[0][0]).toContain("status IN ('PENDING','WAITING_QUOTA','PREPARING')");
  });
});
