import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { readRoleplayQaRevisionEvidence } from './qa-revision-read';

const score = (v: number) => ({dimensions:[v,v,v,v,v],criticalError:false,total:v*10});
const first = {
  sessionId:'s1',originalQaId:7,revision:1,requestId:'00000000-0000-0000-0000-000000000001',
  requestedBy:'requester',approvedBy:'approver',reason:'Synthetic correction reason',
  formulaVersion:'roleplay-decimal-v2',before:score(800),after:score(900),
};
const row = {
  sessionId:'s1',qaScoreId:7,status:'EVALUATED',productionLogId:null,evaluatorId:'reviewer',
  evaluatedAt:new Date('2026-11-01T00:00:00Z'),frozen:true,...score(800),
  revisionCount:'1',lastRevision:1,revisions:[first],
};
function fixture(rows:unknown=[row]){
  const query=vi.fn().mockResolvedValue(rows);
  const tx={$queryRaw:query} as unknown as Pick<Prisma.TransactionClient,'$queryRaw'>;
  return {query,read:(sessionId='s1',candidateId=5)=>readRoleplayQaRevisionEvidence(tx,sessionId,candidateId)};
}
describe('experimental scoped QA revision snapshot',()=>{
  it('reads candidate-scoped evidence and independent count in one SQL statement',async()=>{
    const f=fixture();
    expect(await f.read()).toMatchObject({verified:true,revision:1,effective:{totalScore:90},activationAuthorized:false});
    expect(f.query).toHaveBeenCalledOnce();
    const [sql,...values]=f.query.mock.calls[0];
    const statement=sql.join('');
    expect(statement).toContain('count(*)');
    expect(statement).toContain('max(revision)');
    expect(statement).toContain('ORDER BY r.revision');
    expect(statement).toContain('s.recruitment_candidate_id=');
    for(const table of ['roleplay_sessions','qa_scores','roleplay_qa_revisions']){
      expect(statement).toContain("NOT pg_catalog.row_security_active('public."+table+"'::regclass)");
    }
    expect(values).toEqual([1001,'s1',5]);
    expect(statement).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });
  it.each([
    {revisionCount:'2',lastRevision:2},{lastRevision:2},{revisionCount:'0'},
    {sessionId:'foreign'},{dimensions:[null,800,800,800,800]},
    {criticalError:null},{total:null},{revisions:null},
    {revisionCount:'1001',lastRevision:1001,revisions:Array(1001).fill(first)},
  ])('rejects incomplete or malformed snapshot %j',async patch=>{
    expect(await fixture([{...row,...patch}]).read()).toMatchObject({verified:false});
  });
  it('rejects absent and ambiguous session results',async()=>{
    expect(await fixture([]).read()).toMatchObject({verified:false});
    expect(await fixture([row,row]).read()).toMatchObject({verified:false});
  });
  it('rejects invalid scope before SQL',async()=>{
    const f=fixture();
    for(const id of [0,-1,1.5,NaN]) expect(await f.read('s1',id)).toMatchObject({verified:false});
    expect(await f.read(' ',5)).toMatchObject({verified:false});
    expect(f.query).not.toHaveBeenCalled();
  });
  it('propagates database failures rather than falling back to original score',async()=>{
    const f=fixture();
    f.query.mockRejectedValueOnce(new Error('staged schema unavailable'));
    await expect(f.read()).rejects.toThrow('staged schema unavailable');
  });
});
