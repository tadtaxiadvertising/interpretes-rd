import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { prepareAuthenticatedQaCorrectionRequest } from './qa-revision-request-draft';

const mocks=vi.hoisted(()=>({authorize:vi.fn()}));
vi.mock('./qa-revision-actor-authorization',()=>({authorizeQaRevisionActor:mocks.authorize}));
const scope={actorId:'server-requester',candidateId:5,sessionId:'s1',duty:'request'};
const eligibility={
  sessionId:'s1',openingRequired:'false',laterAttempt:false,bulkReference:false,
  groupActorColumn:false,groupKeyColumn:false,groupLedgerPresent:false,groupActor:null,groupKey:null,
  sequentialColumn:false,sequentialOwner:null,registryPresent:false,
};
const history={sessionId:'s1',qaScoreId:7,status:'EVALUATED',productionLogId:null,evaluatorId:'reviewer',
  evaluatedAt:new Date('2026-11-01T00:00:00Z'),frozen:false,dimensions:[800,800,800,800,800],
  criticalError:false,total:8000,revisionCount:'0',lastRevision:0,revisions:[]};
const proposal={expectedSessionId:'s1',expectedQaScoreId:7,expectedRevision:0,
  requestId:'00000000-0000-0000-0000-000000000001',
  dimensions:{protocol:9,interpretation:9,language:9,service:9,technical:9},
  criticalError:false,reason:'Synthetic authenticated correction'};
function fixture(){
  const query=vi.fn().mockResolvedValueOnce([scope]).mockResolvedValueOnce([eligibility]).mockResolvedValueOnce([history]);
  const tx={$queryRaw:query};
  const run=vi.fn(async (callback:(value:unknown)=>unknown)=>callback(tx));
  const db={$transaction:run} as unknown as Pick<PrismaClient,'$transaction'>;
  return {query,tx,run,prepare:(p:unknown=proposal,s='s1',c=5)=>prepareAuthenticatedQaCorrectionRequest(db,s,c,p)};
}
describe('authenticated unsigned correction request',()=>{
  beforeEach(()=>{
    mocks.authorize.mockReset();
    mocks.authorize.mockResolvedValue({authorized:true,actorId:'server-requester',duty:'request',activationAuthorized:false});
  });
  it('derives the actor and history inside a single scoped read transaction',async()=>{
    const f=fixture();
    expect(await f.prepare()).toEqual({
      prepared:true,draft:{sessionId:'s1',candidateId:5,originalQaId:7,expectedRevision:0,
        requestId:proposal.requestId,requestedBy:'server-requester',reason:proposal.reason,
        formulaVersion:'roleplay-decimal-v2',before:{dimensions:[800,800,800,800,800],criticalError:false,total:8000},
        after:{dimensions:[900,900,900,900,900],criticalError:false,total:9000}},
      requiresReconciliation:true,activationAuthorized:false,
    });
    expect(mocks.authorize).toHaveBeenCalledWith(f.tx,'request');
    expect(f.run).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:'RepeatableRead'});
    expect(f.query).toHaveBeenCalledTimes(3);
    for(const [sql] of f.query.mock.calls) expect(sql.join('')).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });
  it('rejects injected identities and server-owned fields before opening a transaction',async()=>{
    const f=fixture();
    for(const patch of [{requestedBy:'spoofed'},{approvedBy:'fake'},{candidateId:999},
      {requesterGrantId:'1'},{payloadDigest:'fake'},{expiresAt:'tomorrow'},{before:{total:0}}]){
      expect(await f.prepare({...proposal,...patch})).toEqual({prepared:false,reason:'invalid-proposal'});
    }
    expect(f.run).not.toHaveBeenCalled();
    expect(mocks.authorize).not.toHaveBeenCalled();
  });
  it('stops before reading any candidate evidence if the actor lacks the dedicated duty',async()=>{
    mocks.authorize.mockResolvedValueOnce({authorized:false});
    const f=fixture();
    expect(await f.prepare()).toEqual({prepared:false,reason:'permission-unavailable'});
    expect(f.query).not.toHaveBeenCalled();
  });
  it.each([{rows:[]},{rows:[{...scope,actorId:'foreign'}]},{rows:[{...scope,candidateId:6}]},{rows:[{...scope,duty:'approve'}]},{rows:[{...scope,sessionId:'other'}]},{rows:[scope,scope]}])(
    'denies missing, mismatched or ambiguous scope before eligibility/history reads %#',async({rows})=>{
      const f=fixture();
      f.query.mockReset().mockResolvedValueOnce(rows);
      expect(await f.prepare()).toEqual({prepared:false,reason:'candidate-scope-unavailable'});
      expect(f.query).toHaveBeenCalledOnce();
    },
  );
  it('rejects incorrect session or candidate identifiers without opening a transaction',async()=>{
    const f=fixture();
    expect(await f.prepare({...proposal,expectedSessionId:'other'})).toMatchObject({prepared:false});
    expect(await f.prepare(proposal,'s1',0)).toMatchObject({prepared:false});
    expect(f.run).not.toHaveBeenCalled();
  });
  it('rejects ineligible context and stale revisions',async()=>{
    const f=fixture();
    f.query.mockReset().mockResolvedValueOnce([scope]).mockResolvedValueOnce([{...eligibility,laterAttempt:true}]);
    expect(await f.prepare()).toEqual({prepared:false,reason:'unverified-context'});
    expect(f.query).toHaveBeenCalledTimes(2);
    expect(await fixture().prepare({...proposal,expectedRevision:1})).toEqual({prepared:false,reason:'stale-revision'});
  });
  it('does not bypass failed authentication or unavailable evidence',async()=>{
    const f=fixture();
    mocks.authorize.mockRejectedValueOnce(new Error('Unauthorized'));
    await expect(f.prepare()).rejects.toThrow('Unauthorized');
    expect(f.query).not.toHaveBeenCalled();
    const other=fixture();
    other.query.mockReset().mockRejectedValueOnce(new Error('schema unavailable'));
    await expect(other.prepare()).rejects.toThrow('schema unavailable');
  });
});
