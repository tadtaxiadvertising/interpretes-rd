import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync,writeFileSync,rmSync,symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { reviewLocalEvidence } from './component-compatibility-review.mjs';
import { planComponentCompatibility, inspectPlannedCompatibility } from './component-compatibility-plan.mjs';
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

const reviewChecks=['http-contract','authentication-session','roleplay-start-guard',
  'queue-lease-contract','storage-contract','rollback-contract'];
function matrixFixture(plan){
  const scope={scopeId:plan.scopeId,schemaDigest:plan.schemaDigest,configDigest:plan.configDigest,environment:plan.environment};
  const identity=t=>({component:t.component,buildId:t.buildId,imageDigest:t.imageDigest});
  const images=Object.fromEntries(components.map(component=>[component,
    Object.fromEntries(versions.map(version=>[version,identity(plan.combinations.find(c=>c.selection[component]===version).targets[component])]))]));
  const receipts=plan.combinations.map((c,i)=>({...scope,receiptId:hex(i+200,64),
    selection:{...c.selection},observed:Object.fromEntries(components.map(component=>[component,identity(c.targets[component])])),
    checks:Object.fromEntries(reviewChecks.map(check=>[check,'PASS']))}));
  return {...scope,images,receipts};
}
test('complete synthetic matrix matches independently approved plan for review only',()=>{
  const input=fixture(), plan=planComponentCompatibility(input), matrix=matrixFixture(plan);
  matrix.receipts.reverse();
  assert.deepEqual(inspectPlannedCompatibility(input,plan.scopeId,matrix),
    {status:'REVIEW_ONLY',completed:8,required:8,deploymentAuthorized:false,rollbackAuthorized:false});
});
for(const [name,mutate] of [
  ['wrong approval',x=>{x.approved=hex(900,64)}],
  ['self-consistent wrong scope',x=>{x.matrix.scopeId=hex(900,64);for(const r of x.matrix.receipts)r.scopeId=x.matrix.scopeId;}],
  ['self-consistent wrong schema',x=>{x.matrix.schemaDigest=digest(900);for(const r of x.matrix.receipts)r.schemaDigest=x.matrix.schemaDigest;}],
  ['self-consistent wrong configuration',x=>{x.matrix.configDigest=digest(901);for(const r of x.matrix.receipts)r.configDigest=x.matrix.configDigest;}],
  ['self-consistent wrong image digest',x=>{x.matrix.images.api.previous.imageDigest=digest(902);for(const r of x.matrix.receipts)if(r.selection.api==='previous')r.observed.api.imageDigest=digest(902);}],
  ['self-consistent wrong candidate revision',x=>{for(const c of components)x.matrix.images[c].candidate.buildId=hex(903,40);for(const r of x.matrix.receipts)for(const c of components)if(r.selection[c]==='candidate')r.observed[c].buildId=hex(903,40);}],
  ['failed functional check',x=>{x.matrix.receipts[0].checks['storage-contract']='FAIL';}],
  ['missing receipt',x=>{x.matrix.receipts.pop();}],
  ['changed plan input',x=>{x.input.configDigest=digest(904);}],
  ['invalid plan input',x=>{x.input.images.api.previous.expected.digest=digest(905);}],
]){
  test('planned review rejects '+name,()=>{
    const input=fixture(), plan=planComponentCompatibility(input);
    const x={input,approved:plan.scopeId,matrix:matrixFixture(plan)};
    mutate(x);
    assert.deepEqual(inspectPlannedCompatibility(x.input,x.approved,x.matrix),
      {status:'UNRESOLVED',completed:0,required:8,deploymentAuthorized:false,rollbackAuthorized:false});
  });
}

test('offline review CLI accepts exact documents, rejects mismatches and never emits private evidence',()=>{
  const dir=mkdtempSync(join(tmpdir(),'compatibility-review-fixture-'));
  try {
    const input=fixture(), plan=planComponentCompatibility(input), matrix=matrixFixture(plan);
    const inputFile=join(dir,'private-plan.json'), matrixFile=join(dir,'private-matrix.json');
    const cli=fileURLToPath(new URL('./component-compatibility-review.mjs',import.meta.url));
    writeFileSync(inputFile,JSON.stringify(input));writeFileSync(matrixFile,JSON.stringify(matrix));
    const run=(args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:5000});
    const flags={functionalChecksExecuted:0,provenanceVerified:false,deploymentAuthorized:false,rollbackAuthorized:false};
    const unresolved={status:'UNRESOLVED',completed:0,required:8,...flags};
    const planned=run(['--plan-local',inputFile]);
    assert.equal(planned.status,0);assert.equal(planned.stderr,'');
    assert.deepEqual(JSON.parse(planned.stdout),{status:'PLAN_ONLY',scopeId:plan.scopeId,planned:8,required:8,...flags});
    const args=['--review-local',inputFile,plan.scopeId,matrixFile];
    const reviewed=run(args);
    assert.equal(reviewed.status,0);assert.equal(reviewed.stderr,'');
    assert.deepEqual(JSON.parse(reviewed.stdout),{status:'REVIEW_ONLY',completed:8,required:8,...flags});
    const link=join(dir,'link.json');symlinkSync(matrixFile,link);
    const large=join(dir,'large.json');writeFileSync(large,' '.repeat(16385));
    const duplicate=join(dir,'duplicate.json');
    writeFileSync(duplicate,'{"scopeId":"private-fixture",'+JSON.stringify(matrix).slice(1));
    const malformed=join(dir,'malformed.json');writeFileSync(malformed,'{"private-fixture":');
    for(const bad of [[],[inputFile],['--plan-local',inputFile,'extra'],['--plan-local',duplicate],
      ['--review-local',inputFile,'wrong',matrixFile],['--review-local',inputFile,hex(999,64),matrixFile],
      ...[link,large,duplicate,malformed,join(dir,'missing.json'),dir].map(file=>[args[0],args[1],args[2],file])]){
      const response=run(bad);
      assert.equal(response.status,78);assert.equal(response.stderr,'');
      assert.deepEqual(JSON.parse(response.stdout),unresolved);
    }
    matrix.receipts[0].checks['storage-contract']='FAIL';
    writeFileSync(matrixFile,JSON.stringify(matrix));
    assert.deepEqual(JSON.parse(run(args).stdout),unresolved);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('offline review rejects invalid approval before reading the results file',()=>{
  const input=fixture(), plan=planComponentCompatibility(input), reads=[];
  const read=path=>{reads.push(path);return input;};
  const result=reviewLocalEvidence(['--review-local','plan',hex(999,64),'matrix'],read);
  assert.equal(result.status,'UNRESOLVED');
  assert.deepEqual(reads,['plan']);
  reads.length=0;
  assert.equal(reviewLocalEvidence(['--review-local','plan','invalid','matrix'],read).status,'UNRESOLVED');
  assert.deepEqual(reads,[]);
  assert.equal(reviewLocalEvidence(['--plan-local','plan'],read).scopeId,plan.scopeId);
  assert.deepEqual(reads,['plan']);
});
