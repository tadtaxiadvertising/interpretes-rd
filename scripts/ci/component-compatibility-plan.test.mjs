import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planComponentCompatibility } from './component-compatibility-plan.mjs';
import { createPublicationReceipt } from './verify-published-image-digest.mjs';
const components=['frontend','api','worker'];
const versions=['previous','candidate'];
const repository='tadtaxiadvertising/interpretes-rd';
const publicationContext={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main'};
const hex=(n,length)=>n.toString(16).padStart(length,'0');
const digest=n=>'sha256:'+hex(n,64);
function fixture(){
  const previousSha=hex(1,40),candidateSha=hex(2,40);
  const images=Object.fromEntries(components.map((component,i)=>[component,
    Object.fromEntries(versions.map((version,j)=>{
      const expected={repository,component,buildId:j?candidateSha:previousSha,
        runId:String(i*2+j+100),runAttempt:'1',digest:digest(i*2+j+1)};
      const tag='sha-'+expected.buildId+'-run-'+expected.runId+'-attempt-1';
      const receipt=createPublicationReceipt(
        'ghcr.io/'+repository+'-'+component+':'+tag,
        tag+': digest: '+expected.digest+' size: 100',expected.digest,
        {...publicationContext,GITHUB_REPOSITORY:repository,GITHUB_SHA:expected.buildId,GITHUB_RUN_ID:expected.runId,GITHUB_RUN_ATTEMPT:'1',COMPONENT:component});
      return [version,{receipt,expected}];
    }))]));
  return {previousSha,candidateSha,schemaDigest:digest(100),configDigest:digest(101),images};
}
test('six producer receipts yield eight exact deterministic combinations, not successful checks',()=>{
  const input=fixture();
  const result=planComponentCompatibility(input);
  assert.equal(result.status,'PLAN_ONLY');
  assert.equal(result.planned,8);
  assert.equal(result.functionalChecksExecuted,0);
  for(const key of ['provenanceVerified','deploymentAuthorized','rollbackAuthorized'])assert.equal(result[key],false);
  assert.equal(new Set(result.combinations.map(c=>c.planId)).size,8);
  assert.equal(new Set(result.combinations.map(c=>components.map(k=>c.selection[k]).join('/'))).size,8);
  for(const c of result.combinations){
    assert.ok(Object.isFrozen(c)&&Object.isFrozen(c.targets)&&Object.isFrozen(c.selection));
    for(const component of components){
      const expected=input.images[component][c.selection[component]].expected;
      const target=c.targets[component];
      assert.equal(target.buildId,expected.buildId);
      assert.equal(target.imageDigest,expected.digest);
      assert.equal(target.reference,'ghcr.io/'+repository+'-'+component+'@'+expected.digest);
      assert.ok(Object.isFrozen(target));
    }
  }
  const reversed={...input,images:Object.fromEntries(Object.entries(input.images).reverse())};
  assert.deepEqual(planComponentCompatibility(reversed),result);
  assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.combinations));
  assert.notEqual(planComponentCompatibility({...input,configDigest:digest(999)}).scopeId,result.scopeId);
  assert.notEqual(planComponentCompatibility({...input,schemaDigest:digest(998)}).scopeId,result.scopeId);
  input.images.frontend.previous.expected.digest=digest(777);
  assert.equal(result.combinations[0].targets.frontend.imageDigest,digest(1));
});
for(const [name,mutate] of [
  ['missing receipt',x=>delete x.images.api.previous.receipt],
  ['unexpected component',x=>x.images.extra={}],
  ['missing version',x=>delete x.images.worker.candidate],
  ['swapped component',x=>x.images.api.previous=x.images.frontend.previous],
  ['swapped cohort',x=>x.images.api.previous=x.images.api.candidate],
  ['same revision',x=>x.candidateSha=x.previousSha],
  ['wrong revision',x=>x.previousSha=hex(90,40)],
  ['mutable reference',x=>x.images.worker.candidate.receipt={...x.images.worker.candidate.receipt,reference:'worker:latest'}],
  ['different digest',x=>x.images.frontend.previous.expected.digest=digest(999)],
  ['different attempt',x=>x.images.api.candidate.expected.runAttempt='2'],
  ['bad config digest',x=>x.configDigest='latest'],
  ['unexpected environment',x=>x.environment='production'],
  ['getter',x=>Object.defineProperty(x,'previousSha',{enumerable:true,get(){throw Error('must not read getter')}})],
]){
  test('rejects '+name,()=>{
    const x=fixture();mutate(x);
    const result=planComponentCompatibility(x);
    assert.equal(result.status,'UNRESOLVED');
    assert.equal(result.planned,0);
    assert.equal(result.functionalChecksExecuted,0);
    assert.deepEqual(result.combinations,[]);
    assert.equal(result.deploymentAuthorized,false);
    assert.equal(result.rollbackAuthorized,false);
    assert.equal(result.provenanceVerified,false);
  });
}
test('rejects a validly formed receipt from a different repository or duplicated digest',()=>{
  for(const kind of ['repo','digest']){
    const x=fixture();
    const entry=x.images.worker.candidate;
    const e={...entry.expected,...(kind==='repo'?{repository:'other/repo'}:{digest:x.images.api.previous.expected.digest})};
    const tag='sha-'+e.buildId+'-run-'+e.runId+'-attempt-'+e.runAttempt;
    const receipt=createPublicationReceipt('ghcr.io/'+e.repository+'-'+e.component+':'+tag,
      tag+': digest: '+e.digest+' size: 100',e.digest,
      {...publicationContext,GITHUB_REPOSITORY:e.repository,GITHUB_SHA:e.buildId,GITHUB_RUN_ID:e.runId,GITHUB_RUN_ATTEMPT:e.runAttempt,COMPONENT:e.component});
    x.images.worker.candidate={expected:e,receipt};
    assert.equal(planComponentCompatibility(x).status,'UNRESOLVED');
  }
});
