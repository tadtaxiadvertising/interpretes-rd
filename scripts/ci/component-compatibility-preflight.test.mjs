import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planComponentCompatibility } from './component-compatibility-plan.mjs';
import { preflightComponentCompatibility } from './component-compatibility-preflight.mjs';
import { workerOfflineProbe } from './recovery-image-rehearsal.mjs';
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

function setup(){
  const input=fixture();
  const plan=planComponentCompatibility(input);
  const env={...publicationContext,GITHUB_REPOSITORY:repository,
    COMPATIBILITY_PREFLIGHT_APPROVED:'true',COMPATIBILITY_APPROVED_SCOPE:plan.scopeId,
    PATH:'/fixture/bin',HOME:'/fixture',GITHUB_TOKEN:'private-fixture'};
  const targets=new Map();
  const ids=new Map();
  for(const c of plan.combinations)for(const t of Object.values(c.targets)){
    if(targets.has(t.reference))continue;
    const id=digest(targets.size+1000);
    targets.set(t.reference,{t,id});
    ids.set(id,t);
  }
  return {input,plan,env,targets,ids};
}
function mock(f,alter=(value)=>value){
  const calls=[];
  const run=(command,args,opts)=>{
    calls.push({command,args,opts});
    assert.equal(command,'docker');
    assert.deepEqual(args.slice(0,2),['--host','unix:///var/run/docker.sock']);
    assert.equal(opts.env.GITHUB_TOKEN,undefined);
    assert.equal(opts.killSignal,'SIGKILL');
    assert.equal(opts.shell,false);
    let response;
    if(args[2]==='image'&&args[3]==='inspect'){
      const ref=args.at(-1),{t,id}=f.targets.get(ref);
      response={status:0,stdout:JSON.stringify({Id:id,Os:'linux',Architecture:'amd64',RepoDigests:[ref],
        Config:{User:({frontend:'nextjs',api:'apiuser',worker:'worker'})[t.component],Labels:{
          'org.opencontainers.image.revision':t.buildId,
          'org.opencontainers.image.source':'https://github.com/'+repository,
        }}})};
    }else{
      assert.equal(args[2],'run');
      for(const flag of ['--pull=never','--read-only','--no-healthcheck','--cap-drop=ALL','--security-opt=no-new-privileges'])assert.ok(args.includes(flag));
      assert.equal(args[args.indexOf('--network')+1],'none');
      assert.ok(!args.includes('--mount')&&!args.includes('-v')&&!args.includes('--user'));
      const id=args[args.indexOf('--entrypoint')+2];
      const t=f.ids.get(id);
      assert.ok(t);
      assert.ok(args.includes('EXPECTED_BUILD_SHA='+t.buildId));
      assert.deepEqual(args.slice(args.indexOf(id)+1),t.component==='worker'?
        ['--input-type=module','-e',workerOfflineProbe]:['/opt/interpreters-image-identity.mjs','verify',t.component]);
      response={status:0,stdout:t.component==='worker'?'':'Offline component identity confirmed.'};
    }
    return alter(response,calls.length,args);
  };
  return {calls,run};
}
test('six local image probes pin eight cases without starting apps or declaring functional PASS',()=>{
  const f=setup(),m=mock(f);
  const r=preflightComponentCompatibility(f.input,f.env,m.run);
  assert.equal(r.status,'LOCAL_PREFLIGHT_ONLY');
  assert.equal(r.verifiedImages,6);
  assert.equal(m.calls.length,12);
  assert.equal(r.cases.length,8);
  assert.equal(r.functionalChecksExecuted,0);
  for(const flag of ['applicationStarted','compatibilityVerified','provenanceVerified','deploymentAuthorized','rollbackAuthorized'])assert.equal(r[flag],false);
  for(const c of r.cases){
    assert.equal(c.scopeId,f.plan.scopeId);
    assert.ok(Object.isFrozen(c)&&Object.isFrozen(c.targets));
    for(const t of Object.values(c.targets)){
      assert.equal(t.localImageId,f.targets.get(t.reference).id);
      assert.ok(Object.isFrozen(t));
    }
  }
});
test('scope, context and receipt mismatch prevent every Docker call',()=>{
  const f=setup();
  for(const change of [{COMPATIBILITY_APPROVED_SCOPE:digest(1)},{COMPATIBILITY_PREFLIGHT_APPROVED:'false'},
    {RUNNER_ENVIRONMENT:'self-hosted'},{GITHUB_EVENT_NAME:'push'},{GITHUB_REF:'refs/heads/feature'},
    {DOCKER_HOST:'tcp://fixture.invalid:2375'},{DOCKER_CONTEXT:'remote'},{DOCKER_TLS_VERIFY:'1'}]){
    const m=mock(f);
    assert.equal(preflightComponentCompatibility(f.input,{...f.env,...change},m.run).status,'UNRESOLVED');
    assert.equal(m.calls.length,0);
  }
  const m=mock(f);
  f.input.images.api.previous.expected.digest=digest(999);
  assert.equal(preflightComponentCompatibility(f.input,f.env,m.run).status,'UNRESOLVED');
  assert.equal(m.calls.length,0);
});
test('missing local image, wrong digest or failed offline probe blocks all cases',()=>{
  const f=setup();
  for(const alter of [
    (r,n)=>n===3?{status:1,stderr:'private fixture'}:r,
    (r,n)=>n===3?{status:0,stdout:JSON.stringify({...JSON.parse(r.stdout),RepoDigests:[]})}:r,
    (r,n)=>n===4?{status:null,signal:'SIGKILL'}:r,
    (r,n)=>n===4?{status:0,stdout:'incorrect verifier output'}:r,
  ]){
    const m=mock(f,alter);
    const r=preflightComponentCompatibility(f.input,f.env,m.run);
    assert.equal(r.status,'UNRESOLVED');
    assert.equal(r.verifiedImages,1);
    assert.deepEqual(r.cases,[]);
    assert.equal(r.functionalChecksExecuted,0);
    assert.ok(m.calls.length<=4);
    assert.equal(r.deploymentAuthorized,false);
  }
});
test('distinct registry digests cannot reuse one local image ID',()=>{
  const f=setup();
  const first=[...f.targets.values()][0].id;
  // The first three probes are for different components. Alter the second
  // inspect result but let the offline probe succeed as a synthetic response.
  let calls=0;
  const m=mock(f);
  const r=preflightComponentCompatibility(f.input,f.env,(cmd,args,opts)=>{
    calls++;
    if(calls===4)return {status:0,stdout:'Offline component identity confirmed.'};
    const response=m.run(cmd,args,opts);
    if(calls===3)return {status:0,stdout:JSON.stringify({...JSON.parse(response.stdout),Id:first})};
    return response;
  });
  assert.equal(r.status,'UNRESOLVED');
  assert.equal(r.verifiedImages,1);
  assert.deepEqual(r.cases,[]);
  assert.equal(calls,4);
});
