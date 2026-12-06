import { describe, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient } from '@prisma/client';
import { inspectQaRevisionEligibility, prepareScopedQaRevisionPreview } from './qa-revision-eligibility';

const row={
  sessionId:'s1',openingRequired:'false',laterAttempt:false,bulkReference:false,
  groupActorColumn:false,groupKeyColumn:false,groupLedgerPresent:false,groupActor:null,groupKey:null,
  sequentialColumn:false,sequentialOwner:null,registryPresent:false,
};
const proposal={expectedSessionId:'s1',expectedQaScoreId:7,expectedRevision:0,
  requestId:'00000000-0000-0000-0000-000000000002',
  dimensions:{protocol:9,interpretation:9,language:9,service:9,technical:9},
  criticalError:false,reason:'Synthetic correction reason'};
const actors={requestedBy:'requester',approvedBy:'approver'};
const history={sessionId:'s1',qaScoreId:7,status:'EVALUATED',productionLogId:null,evaluatorId:'reviewer',
  evaluatedAt:new Date('2026-11-01T00:00:00Z'),frozen:false,dimensions:[800,800,800,800,800],
  criticalError:false,total:8000,revisionCount:'0',lastRevision:0,revisions:[]};
function fixture(rows:unknown=[row]){
  const query=vi.fn().mockResolvedValue(rows);
  const tx={$queryRaw:query} as unknown as Pick<Prisma.TransactionClient,'$queryRaw'>;
  return {query,inspect:(sessionId='s1',candidateId=5)=>inspectQaRevisionEligibility(tx,sessionId,candidateId)};
}
describe('experimental persisted QA eligibility',()=>{
  it('derives eligibility from a candidate-scoped read with full visibility',async()=>{
    const f=fixture();
    expect(await f.inspect()).toMatchObject({eligible:true,context:{ownershipVerified:true,laterAttemptExists:false,sequentialOrGroup:false,openingRequired:false}});
    const [sql,...params]=f.query.mock.calls[0];
    expect(params).toEqual(['s1',5]);
    expect(sql.join('')).toContain('newer.created_at>=s.created_at');
    expect(sql.join('')).toContain('private-base/bulk-');
    expect(sql.join('')).toContain("NOT pg_catalog.row_security_active('public.roleplay_scenarios'::regclass)");
    expect(f.query).toHaveBeenCalledOnce();
  });
  it.each([
    {sessionId:'foreign'},{openingRequired:null},{openingRequired:'true'},
    {laterAttempt:true},{bulkReference:true},{groupActorColumn:true},
    {groupLedgerPresent:true},{groupActor:'actor'},{groupKey:'request'},
    {registryPresent:true},{sequentialColumn:true},{laterAttempt:null},
    {sequentialColumn:true,registryPresent:true,sequentialOwner:'orphan-owner'},
    {sequentialColumn:true,registryPresent:true,sequentialOwner:''},{sequentialOwner:undefined},
  ])('rejects unverified eligibility %j',async patch=>{
    expect(await fixture([{...row,...patch}]).inspect()).toEqual({eligible:false});
  });
  it('rejects missing and ambiguous sessions and invalid candidate identifiers',async()=>{
    expect(await fixture([]).inspect()).toEqual({eligible:false});
    expect(await fixture([row,row]).inspect()).toEqual({eligible:false});
    const f=fixture();
    expect(await f.inspect('s1',2147483648)).toEqual({eligible:false});
    expect(f.query).not.toHaveBeenCalled();
  });
  it.each([[true,false,true],[true,true,false],[false,false,false]])(
    'requires full visibility and no sequential link (%s,%s)',async(visible,linked,eligible)=>{
      const f=fixture([{...row,sequentialColumn:true,registryPresent:true}]);
      f.query.mockResolvedValueOnce([{...row,sequentialColumn:true,registryPresent:true}]).mockResolvedValueOnce([{visible,linked}]);
      expect(await f.inspect()).toMatchObject({eligible});
      expect(f.query).toHaveBeenCalledTimes(2);
      expect(f.query.mock.calls[1][0].join('')).toContain("NOT pg_catalog.row_security_active('public.roleplay_project_assignments'::regclass)");
    },
  );
  it('does not fall back when the database read fails',async()=>{
    const f=fixture();f.query.mockRejectedValueOnce(new Error('schema unavailable'));
    await expect(f.inspect()).rejects.toThrow('schema unavailable');
  });
});
describe('scoped QA preview transaction',()=>{
  function transaction(eligibility:unknown=[row]){
    const query=vi.fn().mockResolvedValueOnce(eligibility).mockResolvedValueOnce([history]);
    const run=vi.fn(async (callback:(tx:unknown)=>unknown)=>callback({$queryRaw:query}));
    const db={$transaction:run} as unknown as Pick<PrismaClient,'$transaction'>;
    return {query,run,prepare:(p=proposal)=>prepareScopedQaRevisionPreview(db,'s1',5,p,actors)};
  }
  it('derives context and prepares from one repeatable-read transaction',async()=>{
    const f=transaction();
    expect(await f.prepare()).toMatchObject({prepared:true,draft:{revision:1,before:{total:8000},after:{total:9000}},activationAuthorized:false});
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.run.mock.calls[0][0]).toBeTypeOf('function');
    expect(f.run).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:'RepeatableRead'});
    expect(f.query).toHaveBeenCalledTimes(2);
  });
  it('stops before history read if ineligible',async()=>{
    const f=transaction([{...row,laterAttempt:true}]);
    expect(await f.prepare()).toEqual({prepared:false,reason:'unverified-context'});
    expect(f.query).toHaveBeenCalledOnce();
  });
  it('rejects foreign session before opening a transaction',async()=>{
    const f=transaction();
    expect(await f.prepare({...proposal,expectedSessionId:'foreign'})).toEqual({prepared:false,reason:'invalid-identity'});
    expect(f.run).not.toHaveBeenCalled();
  });
});
