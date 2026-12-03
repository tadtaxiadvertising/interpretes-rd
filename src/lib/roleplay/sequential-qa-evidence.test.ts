import { describe, expect, it } from 'vitest';
import { verifySequentialQaEvidence, type SequentialQaEvidence } from './sequential-qa-evidence';
import { evaluateSequentialPart } from './sequential-project-policy';

const evidence=():SequentialQaEvidence=>({
  sessionId:'session-1',status:'EVALUATED',qaScoreId:9,evaluatorId:'admin-1',evaluatedAt:new Date('2026-12-03T12:00:00Z'),
  score:{id:9,productionLogId:null,dimensions:{protocol:7,interpretation:7,language:7,service:7,technical:7},criticalError:false,totalScore:70},
  opening:{required:false,recording:null,review:null},
});

describe('sequential QA evidence (experimental, no active route)',()=>{
  it('verifies the canonical pass boundary using the shared scoring function',()=>{
    expect(verifySequentialQaEvidence(evidence())).toEqual({verdict:'passed',totalScore:70});
  });
  it('distinguishes an EVALUATED failure from a pass',()=>{
    const input=evidence();
    input.score!.dimensions={protocol:6,interpretation:6,language:6,service:6,technical:6};
    input.score!.totalScore=60;
    expect(verifySequentialQaEvidence(input)).toEqual({verdict:'failed',totalScore:60});
    input.score!.criticalError=true;input.score!.totalScore=0;
    expect(verifySequentialQaEvidence(input)).toEqual({verdict:'failed',totalScore:0});
  });
  it('rejects absent, mismatched or production-call QA records',()=>{
    for(const change of [
      {qaScoreId:null},{qaScoreId:10},{evaluatorId:null},{evaluatedAt:null},{evaluatedAt:new Date(NaN)},
      {score:null},{score:{...evidence().score!,productionLogId:1}},
    ]) expect(verifySequentialQaEvidence({...evidence(),...change})).toEqual({verdict:'unknown',reason:'missing-qa'});
  });
  it('rejects nonterminal states even with a valid score',()=>{
    expect(verifySequentialQaEvidence({...evidence(),status:'UNDER_REVIEW'})).toEqual({verdict:'unknown',reason:'not-evaluated'});
  });
  it('does not convert missing scores or a null critical flag to zero or false',()=>{
    for(const score of [
      {...evidence().score!,criticalError:null},
      {...evidence().score!,totalScore:null},
      {...evidence().score!,dimensions:{...evidence().score!.dimensions,protocol:null}},
      {...evidence().score!,dimensions:{...evidence().score!.dimensions,protocol:Infinity}},
    ]) expect(verifySequentialQaEvidence({...evidence(),score})).toEqual({verdict:'unknown',reason:'invalid-score'});
  });
  it('rejects inconsistent persisted totals and terminal statuses',()=>{
    expect(verifySequentialQaEvidence({...evidence(),score:{...evidence().score!,totalScore:70.01}})).toEqual({verdict:'unknown',reason:'score-mismatch'});
    expect(verifySequentialQaEvidence({...evidence(),status:'FAILED'})).toEqual({verdict:'unknown',reason:'score-mismatch'});
    const input=evidence();input.status='PASSED';input.score!.criticalError=true;input.score!.totalScore=0;
    expect(verifySequentialQaEvidence(input)).toEqual({verdict:'unknown',reason:'score-mismatch'});
  });
  it('requires explicit opening evidence and matching session and reviewer',()=>{
    expect(verifySequentialQaEvidence({...evidence(),opening:null})).toEqual({verdict:'unknown',reason:'opening-unverified'});
    expect(verifySequentialQaEvidence({...evidence(),opening:{required:null,recording:null,review:null}})).toEqual({verdict:'unknown',reason:'opening-unverified'});
    const input=evidence();
    input.opening={required:true,recording:{sourceAudioPath:'openings/session-1/12345678-1234-4234-8234-123456789abc.mp3',durationSec:20,confirmedAt:new Date('2026-12-03T11:00:00Z')},review:{sessionId:'session-1',reviewerId:'admin-1',criteria:{englishIntro:true,spanishIntro:true,professionalRole:true,consecutiveGuidance:true,clarity:false}}};
    expect(verifySequentialQaEvidence(input)).toEqual({verdict:'passed',totalScore:70});
    input.opening.review!.reviewerId='other-admin';
    expect(verifySequentialQaEvidence(input)).toEqual({verdict:'unknown',reason:'opening-unverified'});
    input.opening.review!.reviewerId='admin-1';input.opening.review!.sessionId='another-session';
    expect(verifySequentialQaEvidence(input)).toEqual({verdict:'unknown',reason:'opening-unverified'});
    input.opening.review!.sessionId='session-1';delete input.opening.review!.criteria.clarity;
    expect(verifySequentialQaEvidence(input)).toEqual({verdict:'unknown',reason:'opening-unverified'});
    input.opening.review!.criteria.clarity=true;input.opening.recording!.sourceAudioPath='openings/other/12345678-1234-4234-8234-123456789abc.mp3';
    expect(verifySequentialQaEvidence(input)).toEqual({verdict:'unknown',reason:'opening-unverified'});
  });
  it('feeds the isolated progression policy only a verified verdict',()=>{
    const version={id:'v1',parts:[{number:1,digest:'a'.repeat(64)},{number:2,digest:'b'.repeat(64)}]};
    const history={status:'EVALUATED' as const,projectVersionId:'v1',partNumber:1,partDigest:'a'.repeat(64)};
    const valid=verifySequentialQaEvidence(evidence());
    expect(evaluateSequentialPart(version,2,[{...history,qaVerdict:valid.verdict}])).toEqual({allowed:true});
    const invalid=verifySequentialQaEvidence({...evidence(),score:null});
    expect(evaluateSequentialPart(version,2,[{...history,qaVerdict:invalid.verdict}])).toEqual({allowed:false,reason:'previous-part-verdict-unverified'});
  });
});
