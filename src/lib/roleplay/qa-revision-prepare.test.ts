import { describe, expect, it } from 'vitest';
import { prepareRoleplayQaRevision, prepareRoleplayQaCorrectionRequest, MAX_QA_REVISIONS } from './qa-revision-prepare';

const score=(v:number)=>({dimensions:[v,v,v,v,v],criticalError:false,total:v*10});
const dimensions=(v:number)=>({protocol:v,interpretation:v,language:v,service:v,technical:v});
const original={
  sessionId:'s1',qaScoreId:7,status:'EVALUATED',productionLogId:null,
  evaluatorId:'reviewer',evaluatedAt:new Date('2026-11-01T00:00:00Z'),frozen:false,score:score(800),
};
const proposal={
  expectedSessionId:'s1',expectedQaScoreId:7,expectedRevision:0,
  requestId:'00000000-0000-0000-0000-000000000001',
  dimensions:dimensions(9),criticalError:false,reason:'Synthetic correction reason',
};
const context={ownershipVerified:true,laterAttemptExists:false,sequentialOrGroup:false,openingRequired:false};
const actors={requestedBy:'requester',approvedBy:'approver'};
const first={
  sessionId:'s1',originalQaId:7,revision:1,requestId:proposal.requestId,
  ...actors,reason:proposal.reason,formulaVersion:'roleplay-decimal-v2',before:score(800),after:score(900),
};
const nextProposal={...proposal,expectedRevision:1,requestId:'00000000-0000-0000-0000-000000000002',dimensions:dimensions(9.5)};
describe('experimental preparation of a QA revision',()=>{
  it('constructs exact first revision without writing or authorizing activation',()=>{
    expect(prepareRoleplayQaRevision(original,[],proposal,context,actors)).toEqual({
      prepared:true,draft:first,requiresReconciliation:true,activationAuthorized:false,
    });
    expect(original.score.total).toBe(8000);
    expect(original.frozen).toBe(false);
  });
  it('uses the last verified score instead of the original for subsequent corrections',()=>{
    expect(prepareRoleplayQaRevision({...original,frozen:true},[first],nextProposal,context,actors)).toMatchObject({
      prepared:true,draft:{revision:2,before:score(900),after:score(950)},
    });
  });
  it.each([
    [{expectedRevision:1},'stale-revision'],
    [{expectedSessionId:'foreign'},'invalid-identity'],
    [{expectedQaScoreId:8},'invalid-identity'],
    [{requestId:'invalid'},'invalid-request-id'],
    [{dimensions:dimensions(6)},'verdict-change'],
    [{dimensions:dimensions(8)},'unchanged'],
    [{dimensions:{...dimensions(7),protocol:3.57,interpretation:10}},'formula-disagreement'],
  ] as const)('rejects an incompatible proposal %j',(patch,reason)=>{
    expect(prepareRoleplayQaRevision(original,[],{...proposal,...patch},context,actors)).toEqual({prepared:false,reason});
  });
  it('rejects repeated request IDs even if the proposal matches',()=>{
    expect(prepareRoleplayQaRevision({...original,frozen:true},[first],proposal,context,actors))
      .toEqual({prepared:false,reason:'duplicate-request'});
  });
  it('rejects a stale revision or a no-op against the effective score',()=>{
    expect(prepareRoleplayQaRevision({...original,frozen:true},[first],{...nextProposal,expectedRevision:0},context,actors))
      .toEqual({prepared:false,reason:'stale-revision'});
    expect(prepareRoleplayQaRevision({...original,frozen:true},[first],{...nextProposal,dimensions:dimensions(9)},context,actors))
      .toEqual({prepared:false,reason:'unchanged'});
  });
  it.each([{ownershipVerified:false},{laterAttemptExists:true},{sequentialOrGroup:true},{openingRequired:null},{openingRequired:true}])(
    'rejects unsupported context %j',patch=>{
      expect(prepareRoleplayQaRevision(original,[],proposal,{...context,...patch},actors))
        .toEqual({prepared:false,reason:'unverified-context'});
    },
  );
  it.each([{requestedBy:''},{approvedBy:' requester '},{approvedBy:'x'.repeat(257)}])('rejects invalid actors %j',patch=>{
    expect(prepareRoleplayQaRevision(original,[],proposal,context,{...actors,...patch})).toEqual({prepared:false,reason:'invalid-actors'});
  });
  it('rejects incomplete, corrupted and over-limit history',()=>{
    expect(prepareRoleplayQaRevision({...original,frozen:true},[],proposal,context,actors))
      .toEqual({prepared:false,reason:'incomplete-history'});
    expect(prepareRoleplayQaRevision({...original,frozen:true},[{...first,revision:2}],proposal,context,actors))
      .toEqual({prepared:false,reason:'invalid-revision'});
    expect(prepareRoleplayQaRevision({...original,frozen:true},Array(MAX_QA_REVISIONS).fill(first),proposal,context,actors))
      .toEqual({prepared:false,reason:'revision-limit'});
  });
});

describe('unsigned correction request preparation',()=>{
  it('preserves exact revision content without inventing approval',()=>{
    const result=prepareRoleplayQaCorrectionRequest(original,[],proposal,context,'requester');
    const {approvedBy,revision,...content}=first;
    expect(result).toEqual({prepared:true,draft:{...content,expectedRevision:revision-1},
      requiresReconciliation:true,activationAuthorized:false});
    expect(approvedBy).toBe('approver');
  });
  it('uses effective evidence and rejects stale proposals without a reviewer',()=>{
    const snapshot={...original,frozen:true};
    expect(prepareRoleplayQaCorrectionRequest(snapshot,[first],nextProposal,context,'requester'))
      .toMatchObject({prepared:true,draft:{expectedRevision:1,before:score(900),after:score(950)}});
    expect(prepareRoleplayQaCorrectionRequest(snapshot,[first],{...nextProposal,expectedRevision:0},context,'requester'))
      .toEqual({prepared:false,reason:'stale-revision'});
  });
  it('requires a canonical requester identity',()=>{
    for(const identity of ['', ' requester ', 'x'.repeat(257)]) {
      expect(prepareRoleplayQaCorrectionRequest(original,[],proposal,context,identity))
        .toEqual({prepared:false,reason:'invalid-actors'});
    }
  });
});
