// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { createPostgresTextQuota,readTextQuotaLimits } from './text-quota';
const limits={tokensPerMinute:7200,tokensPerDay:180000,requestsPerMinute:27,requestsPerDay:900};
function mockPool(rows:unknown[]=[{reserved:1}],fail?:string){
  const query=vi.fn(async(sql:string,params?:unknown[])=>{void params;if(fail&&sql.trimStart().startsWith(fail))throw Error('internal detail');return {rows:sql.includes('WITH usage')?rows:[]};});
  const release=vi.fn();
  const connect=vi.fn(async()=>({query,release}) as unknown as PoolClient);
  return {query,release,connect};
}
describe('persistent text budget',()=>{
  it('requires explicit valid budgets and rejects inflated limits',()=>{
    expect(()=>readTextQuotaLimits({})).toThrow('text_quota_unconfirmed');
    expect(()=>createPostgresTextQuota(mockPool(),{...limits,tokensPerMinute:7201})).toThrow('invalid_text_quota_configuration');
    expect(readTextQuotaLimits({GROQ_TEXT_TOKENS_PER_MINUTE:'7200',GROQ_TEXT_TOKENS_PER_DAY:'180000',GROQ_TEXT_REQUESTS_PER_MINUTE:'27',GROQ_TEXT_REQUESTS_PER_DAY:'900'})).toEqual(limits);
  });
  it('locks before checking shared usage and commits before returning',async()=>{
    const pool=mockPool();
    expect(await createPostgresTextQuota(pool,limits).reserve({model:'openai/gpt-oss-20b',estimatedTokens:3000})).toBe(true);
    expect(pool.query.mock.calls[3][0]).toContain('pg_advisory_xact_lock');
    expect(pool.query.mock.calls[4][0]).not.toContain('WHERE model=');
    expect(pool.query.mock.calls[4][1]).toEqual(['openai/gpt-oss-20b',3000,7200,180000,27,900]);
    expect(pool.query.mock.calls[5][0]).toBe('COMMIT');
  });
  it('denies exhausted shared quota',async()=>{
    expect(await createPostgresTextQuota(mockPool([]),limits).reserve({model:'openai/gpt-oss-120b',estimatedTokens:3000})).toBe(false);
  });
  it.each(['SELECT pg_advisory','WITH usage','COMMIT'])('fails closed on %s',async(fail)=>{
    const pool=mockPool([],fail);
    await expect(createPostgresTextQuota(pool,limits).reserve({model:'openai/gpt-oss-20b',estimatedTokens:3000})).rejects.toMatchObject({code:'text_quota_unavailable'});
    expect(pool.query).toHaveBeenCalledWith('ROLLBACK');
  });
});
