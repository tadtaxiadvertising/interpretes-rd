import { describe, expect, it } from 'vitest';
import { evaluateSequentialPart, type SequentialAssignmentHistory, type SequentialProjectVersion } from './sequential-project-policy';

const version:SequentialProjectVersion={id:'version-1',parts:[{number:1,digest:'a'.repeat(64)},{number:2,digest:'b'.repeat(64)},{number:3,digest:'c'.repeat(64)}]};
const row=(part:number,status:SequentialAssignmentHistory['status']):SequentialAssignmentHistory=>({status,projectVersionId:version.id,partNumber:part,partDigest:version.parts[part-1].digest,qaVerdict:status==='EVALUATED'||status==='PASSED'?'passed':status==='FAILED'?'failed':'unknown'});

describe('sequential project assignment policy (not wired to publication)',()=>{
  it('allows the first part only for an otherwise eligible recipient',()=>{
    expect(evaluateSequentialPart(version,1,[])).toEqual({allowed:true});
    expect(evaluateSequentialPart(version,1,[{status:'EVALUATED',projectVersionId:null,partNumber:null,partDigest:null}])).toEqual({allowed:false,reason:'blocking-other-session'});
  });
  it.each(['EVALUATED','PASSED'] as const)('allows the next part after a verified %s predecessor',status=>{
    expect(evaluateSequentialPart(version,2,[row(1,status)])).toEqual({allowed:true});
    expect(evaluateSequentialPart(version,3,[row(2,status),row(1,status)])).toEqual({allowed:true});
  });
  it.each(['DRAFT','INVITED','STARTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW','CANCELLED','EXPIRED'] as const)('requires resolution of a %s predecessor',status=>{
    expect(evaluateSequentialPart(version,2,[row(1,status)])).toEqual({allowed:false,reason:'previous-part-not-reviewed'});
  });
  it.each(['EVALUATED','PASSED'] as const)('requires canonical per-session QA evidence for %s',status=>{
    expect(evaluateSequentialPart(version,2,[{...row(1,status),qaVerdict:'failed'}])).toEqual({allowed:false,reason:'previous-part-failed'});
    expect(evaluateSequentialPart(version,2,[{...row(1,status),qaVerdict:'unknown'}])).toEqual({allowed:false,reason:'previous-part-verdict-unverified'});
    expect(evaluateSequentialPart(version,2,[{...row(1,status),qaVerdict:undefined}])).toEqual({allowed:false,reason:'previous-part-verdict-unverified'});
  });
  it('never allows FAILED status to progress even with a contradictory passed verdict',()=>{
    expect(evaluateSequentialPart(version,2,[{...row(1,'FAILED'),qaVerdict:'passed'}])).toEqual({allowed:false,reason:'previous-part-failed'});
  });
  it('requires separate review after a failed part',()=>{
    expect(evaluateSequentialPart(version,2,[row(1,'FAILED')])).toEqual({allowed:false,reason:'previous-part-failed'});
  });
  it('does not skip a missing earlier part',()=>{
    expect(evaluateSequentialPart(version,3,[row(2,'PASSED')])).toEqual({allowed:false,reason:'previous-part-missing'});
  });
  it.each(['DRAFT','PASSED','CANCELLED','EXPIRED'] as const)('does not silently recreate an existing %s part',status=>{
    expect(evaluateSequentialPart(version,2,[row(1,'PASSED'),row(2,status)])).toEqual({allowed:false,reason:'duplicate-part'});
  });
  it('rejects later parts already present in inconsistent history',()=>{
    expect(evaluateSequentialPart(version,2,[row(1,'PASSED'),row(3,'PASSED')])).toEqual({allowed:false,reason:'future-part-exists'});
  });
  it('preserves unrelated blocking session history',()=>{
    expect(evaluateSequentialPart(version,2,[row(1,'PASSED'),{...row(1,'DRAFT'),projectVersionId:'other-version'}])).toEqual({allowed:false,reason:'blocking-other-session'});
  });
  it('rejects conflicting digest, missing metadata and duplicate history',()=>{
    for(const history of [[{...row(1,'PASSED'),partDigest:'d'.repeat(64)}],[{...row(1,'PASSED'),partNumber:null}],[row(1,'PASSED'),row(1,'PASSED')]]){
      expect(evaluateSequentialPart(version,2,history)).toEqual({allowed:false,reason:'inconsistent-history'});
    }
  });
  it('rejects malformed frozen manifests and out-of-range parts',()=>{
    expect(evaluateSequentialPart({...version,parts:[version.parts[1]]},1,[])).toEqual({allowed:false,reason:'invalid-project'});
    expect(evaluateSequentialPart({...version,parts:[version.parts[0],{number:2,digest:version.parts[0].digest}]},1,[])).toEqual({allowed:false,reason:'invalid-project'});
    expect(evaluateSequentialPart(version,4,[])).toEqual({allowed:false,reason:'unknown-part'});
    expect(evaluateSequentialPart(version,1.5,[])).toEqual({allowed:false,reason:'unknown-part'});
  });
});
