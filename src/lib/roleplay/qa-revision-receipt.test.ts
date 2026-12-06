import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { readFinalizedQaRevisionReceipt } from './qa-revision-receipt';

const mocks=vi.hoisted(()=>({authorize:vi.fn()}));
vi.mock('./qa-revision-actor-authorization',()=>({authorizeQaRevisionActor:mocks.authorize}));
const key='00000000-0000-0000-0000-000000000030';
const digest='ab'.repeat(32);
const row={requestId:key,sessionId:'s1',originalQaId:7,revision:1,afterTotal:9000,createdAt:new Date('2026-12-05T00:00:00Z')};
function fixture(rows:unknown=[row]){
  const query=vi.fn().mockResolvedValue(rows);
  const tx={$queryRaw:query} as unknown as Pick<Prisma.TransactionClient,'$queryRaw'>;
  return {query,tx,read:(s='s1',c=5,k=key,d=digest)=>readFinalizedQaRevisionReceipt(tx,s,c,k,d)};
}
describe('experimental finalized QA receipt recovery',()=>{
  beforeEach(()=>{
    mocks.authorize.mockReset();
    mocks.authorize.mockResolvedValue({authorized:true,actorId:'authenticated-approver',duty:'approve',activationAuthorized:false});
  });
  it('returns only the historical receipt, without retrying an insertion',async()=>{
    const f=fixture();
    const expected={recovered:true,receipt:{requestId:key,sessionId:'s1',originalQaId:7,revision:1,totalScore:90,createdAt:row.createdAt.toISOString()},activationAuthorized:false};
    expect(await f.read()).toEqual(expected);
    expect(await f.read()).toEqual(expected);
    expect(mocks.authorize).toHaveBeenCalledWith(f.tx,'approve');
    expect(f.query).toHaveBeenCalledTimes(2);
    const [sql,...params]=f.query.mock.calls[0];
    expect(params).toEqual([key,'s1',5,digest,'authenticated-approver']);
    expect(sql.join('')).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });
  it('rejects invalid parameters before authentication or SQL',async()=>{
    const f=fixture();
    for(const [s,c,k,d] of [['',5,key,digest],['s1',0,key,digest],['s1',2147483648,key,digest],['s1',5,'bad',digest],['s1',5,key,'xyz']] as const){
      expect(await f.read(s,c,k,d)).toMatchObject({recovered:false});
    }
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
  });
  it('does not look up receipts for unauthorized actors',async()=>{
    mocks.authorize.mockResolvedValueOnce({authorized:false});
    const f=fixture();
    expect(await f.read()).toMatchObject({recovered:false});
    expect(f.query).not.toHaveBeenCalled();
  });
  it.each([{rows:[]},{rows:[row,row]},{rows:[{...row,requestId:'other'}]},{rows:[{...row,sessionId:'foreign'}]},
    {rows:[{...row,originalQaId:0}]},{rows:[{...row,revision:1001}]},{rows:[{...row,afterTotal:10001}]},{rows:[{...row,createdAt:new Date(NaN)}]}])(
    'rejects absent, ambiguous or invalid receipt %#',async({rows})=>{
      expect(await fixture(rows).read()).toMatchObject({recovered:false});
    },
  );
  it('propagates authentication and database errors without fallback',async()=>{
    const f=fixture();
    mocks.authorize.mockRejectedValueOnce(new Error('Unauthorized'));
    await expect(f.read()).rejects.toThrow('Unauthorized');
    expect(f.query).not.toHaveBeenCalled();
    f.query.mockRejectedValueOnce(new Error('receipt schema unavailable'));
    await expect(f.read()).rejects.toThrow('receipt schema unavailable');
  });
});
