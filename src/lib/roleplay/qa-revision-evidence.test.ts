import { describe, expect, it } from 'vitest';
import { verifyRoleplayQaRevisionEvidence } from './qa-revision-evidence';

const score=(v:number)=>({dimensions:[v,v,v,v,v],criticalError:false,total:v*10});
const original={
  sessionId:'s1',qaScoreId:7,status:'EVALUATED',productionLogId:null,
  evaluatorId:'reviewer',evaluatedAt:new Date('2026-11-01T00:00:00Z'),frozen:true,score:score(800),
};
const first={
  sessionId:'s1',originalQaId:7,revision:1,requestId:'00000000-0000-0000-0000-000000000001',
  requestedBy:'requester',approvedBy:'approver',reason:'Synthetic correction reason',
  formulaVersion:'roleplay-decimal-v2',before:score(800),after:score(900),
};
const second={...first,revision:2,requestId:'00000000-0000-0000-0000-000000000002',before:score(900),after:score(950)};

describe('experimental QA revision evidence',()=>{
  it('verifies a contiguous chain without changing original or authorizing activation',()=>{
    expect(verifyRoleplayQaRevisionEvidence(original,[first,second])).toMatchObject({
      verified:true,revision:2,original:{totalScore:80,passed:true},
      effective:{totalScore:95,passed:true},activationAuthorized:false,
    });
    expect(original.score.total).toBe(8000);
  });
  it('verifies original evidence alone only when it is not frozen',()=>{
    expect(verifyRoleplayQaRevisionEvidence({...original,frozen:false},[])).toMatchObject({
      verified:true,revision:0,effective:{totalScore:80},
    });
    expect(verifyRoleplayQaRevisionEvidence(original,[])).toEqual({verified:false,reason:'incomplete-history'});
    expect(verifyRoleplayQaRevisionEvidence({...original,frozen:false},[first])).toEqual({verified:false,reason:'incomplete-history'});
  });
  it.each([
    {qaScoreId:0},{status:'SUBMITTED'},{productionLogId:1},{evaluatorId:null},
    {evaluatedAt:new Date(NaN)},{score:{...score(800),total:8100}},
    {score:{dimensions:[357,1000,700,700,700],criticalError:false,total:6999}},
  ])('rejects invalid baseline %j',patch=>{
    expect(verifyRoleplayQaRevisionEvidence({...original,...patch},[first])).toEqual({verified:false,reason:'invalid-original'});
  });
  it.each([
    {sessionId:'foreign'},{originalQaId:8},{revision:2},{formulaVersion:'roleplay-v1'},
    {requestId:'invalid'},{approvedBy:' requester '},{reason:'short'},
    {before:score(810)},{after:score(800)},{after:{...score(900),total:9001}},
    {after:{dimensions:[357,1000,700,700,700],criticalError:false,total:7000}},
  ])('rejects incompatible revision %j',patch=>{
    expect(verifyRoleplayQaRevisionEvidence(original,[{...first,...patch}])).toEqual({verified:false,reason:'invalid-revision'});
  });
  it('rejects duplicate requests and a stale before snapshot',()=>{
    expect(verifyRoleplayQaRevisionEvidence(original,[first,{...second,requestId:first.requestId}])).toEqual({verified:false,reason:'invalid-revision'});
    expect(verifyRoleplayQaRevisionEvidence(original,[first,{...second,before:score(800)}])).toEqual({verified:false,reason:'invalid-revision'});
  });
  it('rejects a revision that changes the original verdict',()=>{
    expect(verifyRoleplayQaRevisionEvidence(original,[{...first,after:score(600)}])).toEqual({verified:false,reason:'verdict-change'});
  });
  it('preserves a failed verdict across a valid failed-to-failed correction',()=>{
    expect(verifyRoleplayQaRevisionEvidence({...original,score:score(600)},[
      {...first,before:score(600),after:score(650)},
    ])).toMatchObject({verified:true,effective:{totalScore:65,passed:false}});
  });
});
