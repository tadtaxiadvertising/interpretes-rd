// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
const m=vi.hoisted(()=>({auth:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/auth-rbac',()=>({requireRole:m.auth}));
import { reviewIncompleteCandidateRecovery as review } from './incomplete-candidate-recovery-review';
const input={candidateId:5,sessionId:'fixture-session'};
const row={...input,applicationVersion:7,sessionRevision:'2026-11-01 12:00:00.123456+00',
  sessionStatus:'STARTED',applicationStatus:'ROLEPLAY_IN_PROGRESS',initialIndex:true,
  sessionAudioAbsent:true,evaluationAbsent:true,scenarioCount:'1',allScenarioAudioEmpty:true,
  accessCount:'1',validatedExpiredUnused:true,responsesAbsent:true,jobsAbsent:true,
  otherAttemptsAbsent:true,openingSchemaPresent:false,sequentialSchemaPresent:false,
  groupSchemaPresent:false,reservationSchemaPresent:false};
function fixture(scope:unknown[]=[{actorId:'fixture-admin'}],rows:unknown[]=[row]){
  const query=vi.fn().mockResolvedValueOnce(scope).mockResolvedValueOnce(rows);
  const tx=vi.fn(async(callback:(client:unknown)=>unknown)=>callback({$queryRaw:query}));
  const db={$transaction:tx} as unknown as Pick<PrismaClient,'$transaction'>;
  return {query,tx,run:(value:unknown=input)=>review(db,value)};
}
describe('authenticated incomplete candidate review',()=>{
  beforeEach(()=>{m.auth.mockReset().mockResolvedValue({id:'fixture-admin',role:'ADMIN'});});
  it('authenticates first and returns bounded read-only evidence with exact revision',async()=>{
    const f=fixture(undefined,[{...row,tokenHash:'synthetic-private-token'}]);
    const result=await f.run();
    expect(result).toMatchObject({reviewed:true,actorId:'fixture-admin',...input,
      applicationVersion:7,sessionRevision:row.sessionRevision,matchesBaseline:true,
      requiresAdditionalReview:true,activationAuthorized:false});
    expect(JSON.stringify(result)).not.toContain('synthetic-private-token');
    expect(m.auth.mock.invocationCallOrder[0]).toBeLessThan(f.tx.mock.invocationCallOrder[0]);
    expect(f.tx).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:'RepeatableRead',timeout:5000});
    expect(f.query.mock.calls[0].slice(1)).toEqual(['fixture-admin']);
    expect(f.query.mock.calls[1].slice(1)).toEqual(['fixture-session',5]);
    for(const [sql] of f.query.mock.calls)expect(sql.join('')).not.toMatch(/\b(INSERT|UPDATE|DELETE|FOR UPDATE)\b/i);
    expect(f.query.mock.calls[1][0].join('')).toContain('row_security_active');
    expect(Object.isFrozen(result)).toBe(true);
  });
  it('rejects injected authority and invalid identifiers before auth',async()=>{
    const f=fixture();
    for(const value of [{...input,actorId:'fake'},{...input,activationAuthorized:true},
      {...input,candidateId:0},{...input,sessionId:' '},{...input,sessionId:'a\u0000b'},null])
      expect(await f.run(value)).toMatchObject({reviewed:false,reason:'invalid-input'});
    expect(m.auth).not.toHaveBeenCalled();expect(f.tx).not.toHaveBeenCalled();
  });
  it('denies non-admin and changed role before evidence queries',async()=>{
    m.auth.mockResolvedValueOnce({id:'fixture-admin',role:'INTERPRETER'});
    const f=fixture();
    expect(await f.run()).toMatchObject({reviewed:false,reason:'permission-unavailable'});
    expect(f.tx).not.toHaveBeenCalled();
    for(const scope of [[],[{actorId:'other'}],[{actorId:'fixture-admin'},{actorId:'fixture-admin'}]]){
      const g=fixture(scope);
      expect(await g.run()).toMatchObject({reviewed:false,reason:'permission-unavailable'});
      expect(g.query).toHaveBeenCalledTimes(1);
    }
  });
  it('rejects missing, substituted or malformed evidence',async()=>{
    for(const rows of [[],[row,row],[{...row,candidateId:6}],[{...row,sessionId:'other'}],
      [{...row,applicationVersion:-1}],[{...row,sessionRevision:null}],[{...row,accessCount:'2'}],
      [{...row,otherAttemptsAbsent:null}]]){
      expect(await fixture(undefined,rows).run()).toMatchObject({reviewed:false,reason:'unverified-context'});
    }
  });
  it('never classifies an incompatible baseline as a match',async()=>{
    for(const patch of [{sessionStatus:'SUBMITTED'},{applicationStatus:'REJECTED'},{initialIndex:false},
      {sessionAudioAbsent:false},{evaluationAbsent:false},{scenarioCount:'0'},{allScenarioAudioEmpty:false},
      {accessCount:'0'},{validatedExpiredUnused:false},{responsesAbsent:false},{jobsAbsent:false},{otherAttemptsAbsent:false}]){
      expect(await fixture(undefined,[{...row,...patch}]).run()).toMatchObject({
        reviewed:true,matchesBaseline:false,requiresAdditionalReview:true,activationAuthorized:false});
    }
  });
  it('does not infer recovery authorization from absent or present optional schemas',async()=>{
    for(const present of [false,true]){
      expect(await fixture(undefined,[{...row,openingSchemaPresent:present,sequentialSchemaPresent:present,
        groupSchemaPresent:present,reservationSchemaPresent:present}]).run()).toMatchObject({
        reviewed:true,matchesBaseline:true,requiresAdditionalReview:true,activationAuthorized:false,
        evidence:{openingSchemaPresent:present,sequentialSchemaPresent:present,groupSchemaPresent:present,reservationSchemaPresent:present}});
    }
  });
  it('returns a fixed failure on database or auth exception',async()=>{
    const log=vi.spyOn(console,'error').mockImplementation(()=>{});
    try{
      const f=fixture();m.auth.mockRejectedValueOnce(new Error('synthetic-private-auth'));
      expect(await f.run()).toMatchObject({reviewed:false,reason:'unavailable'});
      expect(f.tx).not.toHaveBeenCalled();
      const g=fixture();g.query.mockReset().mockRejectedValueOnce(new Error('synthetic-private-db'));
      expect(await g.run()).toMatchObject({reviewed:false,reason:'unavailable'});
      expect(JSON.stringify(log.mock.calls)).not.toContain('synthetic-private');
    }finally{log.mockRestore();}
  });
});
