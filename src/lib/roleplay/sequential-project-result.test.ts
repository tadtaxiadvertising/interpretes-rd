import { describe, expect, it } from 'vitest';
import { summarizeSequentialProject, type SequentialProjectResultRow } from './sequential-project-result';
import type { SequentialQaEvidence } from './sequential-qa-evidence';

const version={id:'v1',parts:[{number:1,digest:'a'.repeat(64)},{number:2,digest:'b'.repeat(64)},{number:3,digest:'c'.repeat(64)}]};
const row=(number:number,score=8):SequentialProjectResultRow=>{
  const sessionId='session-'+number;
  const qa:SequentialQaEvidence={
    sessionId,status:'EVALUATED',qaScoreId:number,evaluatorId:'qa-1',evaluatedAt:new Date('2026-12-03T12:00:00Z'),
    score:{id:number,productionLogId:null,dimensions:{protocol:score,interpretation:score,language:score,service:score,technical:score},criticalError:false,totalScore:score*10},
    opening:{required:false,recording:null,review:null},
  };
  return {sessionId,status:'EVALUATED',projectVersionId:version.id,partNumber:number,partDigest:version.parts[number-1].digest,qa};
};

describe('experimental sequential project result',()=>{
  it('shows the first or next missing part without a premature overall score',()=>{
    expect(summarizeSequentialProject(version,[])).toMatchObject({state:'incomplete',passedCount:0,nextPart:1,proposedAverage:null});
    expect(summarizeSequentialProject(version,[row(1)])).toMatchObject({state:'incomplete',passedCount:1,nextPart:2,proposedAverage:null});
  });
  it('requires every part to pass and computes only a proposed equal-part average',()=>{
    expect(summarizeSequentialProject(version,[row(3,9),row(1,7),row(2,8.5)])).toEqual({
      state:'complete',passedCount:3,nextPart:null,proposedAverage:81.67,
      parts:[{number:1,state:'passed',totalScore:70},{number:2,state:'passed',totalScore:85},{number:3,state:'passed',totalScore:90}],
    });
  });
  it('never lets high scores compensate for a failed part',()=>{
    expect(summarizeSequentialProject(version,[row(1,10),row(2,6)])).toMatchObject({state:'review-required',passedCount:1,nextPart:null,proposedAverage:null,parts:[{number:1,state:'passed',totalScore:100},{number:2,state:'failed',totalScore:60},{number:3,state:'missing',totalScore:null}]});
  });
  it('waits for active parts and requires review for incomplete QA or cancelled attempts',()=>{
    expect(summarizeSequentialProject(version,[{...row(1),status:'IN_PROGRESS',qa:null}])).toMatchObject({state:'incomplete',nextPart:null,proposedAverage:null});
    expect(summarizeSequentialProject(version,[{...row(1),qa:null}])).toMatchObject({state:'review-required',nextPart:null,proposedAverage:null});
    expect(summarizeSequentialProject(version,[{...row(1),status:'CANCELLED',qa:null}])).toMatchObject({state:'review-required',nextPart:null,proposedAverage:null});
  });
  it('rejects gaps, out-of-order attempts and conflicting identities',()=>{
    for(const history of [
      [row(2)],[row(1,6),row(2)],[row(1),row(1)],
      [{...row(1),partDigest:'d'.repeat(64)}],
      [row(1),{...row(2),sessionId:'session-1'}],
      [{...row(1),qa:row(2).qa}],
      [row(1),{...row(2),qa:{...row(2).qa!,qaScoreId:1,score:row(1).qa!.score}}],
    ]) expect(summarizeSequentialProject(version,history)).toEqual({state:'invalid',reason:'inconsistent-history'});
  });
  it('preserves unrelated legacy blocks and rejects invalid projects',()=>{
    expect(summarizeSequentialProject(version,[{...row(1),projectVersionId:null,partNumber:null,partDigest:null}])).toEqual({state:'invalid',reason:'blocking-other-session'});
    expect(summarizeSequentialProject({...version,parts:[]},[])).toEqual({state:'invalid',reason:'invalid-project'});
  });
});
