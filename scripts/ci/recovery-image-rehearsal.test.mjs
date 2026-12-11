import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {rehearseRecoveryImage,workerOfflineProbe} from './recovery-image-rehearsal.mjs';
import {createPublicationReceipt} from './verify-published-image-digest.mjs';

const repository='tadtaxiadvertising/interpretes-rd';
const buildId='a'.repeat(40);
const digest='sha256:'+'b'.repeat(64);
const localId='sha256:'+'c'.repeat(64);
const env={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',
  GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main',
  GITHUB_REPOSITORY:repository,RECOVERY_REHEARSAL_APPROVED:'true',
  PATH:'/fixture/bin',HOME:'/fixture',GITHUB_TOKEN:'private-fixture-token'};
function fixture(component='api') {
  const expected={repository,component,buildId,runId:'123',runAttempt:'2',digest};
  const base='ghcr.io/'+repository+'-'+component;
  const tag='sha-'+buildId+'-run-123-attempt-2';
  const receipt=createPublicationReceipt(base+':'+tag,tag+': digest: '+digest+' size: 100',digest,{
    ...env,GITHUB_SHA:buildId,GITHUB_RUN_ID:'123',GITHUB_RUN_ATTEMPT:'2',COMPONENT:component,
  });
  const metadata={Id:localId,Os:'linux',Architecture:'amd64',RepoDigests:[base+'@'+digest],
    Config:{User:({api:'apiuser',frontend:'nextjs',worker:'worker'})[component],Labels:{
      'org.opencontainers.image.source':'https://github.com/'+repository,
      'org.opencontainers.image.revision':buildId,
    }}};
  const outputs=[digest, 'pulled',JSON.stringify(metadata),
    component==='worker'?'':
      'Offline component identity confirmed.'];
  return {expected,receipt,metadata,outputs,reference:base+'@'+digest};
}
function mock(outputs) {
  const calls=[];
  return {calls,run:(command,args,opts)=>{
    calls.push({command,args,opts});
    const value=outputs[calls.length-1];
    return typeof value==='string'?{status:0,stdout:value}:value;
  }};
}
test('all components use immutable registry reference and pin inspected local image for offline verification',()=>{
  for(const component of ['frontend','api','worker']){
    const f=fixture(component);
    const m=mock(f.outputs);
    const actual=rehearseRecoveryImage(f.receipt,f.expected,env,m.run);
    assert.equal(actual.status,'ISOLATED_IMAGE_REVIEW_ONLY');
    assert.equal(actual.offlineIdentityVerified,true);
    for(const key of ['applicationStarted','compatibilityVerified','provenanceVerified','deploymentAuthorized','rollbackAuthorized'])
      assert.equal(actual[key],false);
    assert.equal(m.calls.length,4);
    for(const call of m.calls){
      assert.equal(call.command,'docker');
      assert.deepEqual(call.args.slice(0,2),['--host','unix:///var/run/docker.sock']);
      assert.equal(call.opts.shell,false);
      assert.equal(call.opts.killSignal,'SIGKILL');
      assert.equal(call.opts.env.GITHUB_TOKEN,undefined);
    }
    assert.deepEqual(m.calls[1].args.slice(2),['pull','--platform','linux/amd64',f.reference]);
    const args=m.calls[3].args;
    for(const flag of ['--pull=never','--read-only','--no-healthcheck','--cap-drop=ALL','--security-opt=no-new-privileges','--memory=512m','--cpus=1','--pids-limit=128']) assert.ok(args.includes(flag));
    assert.equal(args[args.indexOf('--network')+1],'none');
    assert.equal(args[args.indexOf('--entrypoint')+2],localId);
    assert.ok(!args.includes('-v')&&!args.includes('--mount'));
    assert.ok(!args.includes('--user')&&!args.includes('-u'));
    assert.deepEqual(args.slice(args.indexOf(localId)+1),component==='worker'?
      ['--input-type=module','-e',workerOfflineProbe]:
      ['/opt/interpreters-image-identity.mjs','verify',component]);
    assert.ok(args.includes('EXPECTED_BUILD_SHA='+buildId));
  }
});
test('non-hosted, unapproved or malformed context never calls Docker',()=>{
  const f=fixture();
  for(const change of [{RUNNER_ENVIRONMENT:'self-hosted'},{RECOVERY_REHEARSAL_APPROVED:'false'},
    {GITHUB_EVENT_NAME:'push'},{GITHUB_REF:'refs/heads/feature'},{GITHUB_ACTIONS:'false'},
    {DOCKER_HOST:'tcp://fixture.invalid:2375'},{DOCKER_CONTEXT:'remote'},{DOCKER_TLS_VERIFY:'1'}]){
    const m=mock(f.outputs);
    assert.equal(rehearseRecoveryImage(f.receipt,f.expected,{...env,...change},m.run).status,'UNRESOLVED');
    assert.equal(m.calls.length,0);
  }
  const m=mock(f.outputs);
  assert.equal(rehearseRecoveryImage({...f.receipt,reference:f.receipt.tag},f.expected,env,m.run).status,'UNRESOLVED');
  assert.equal(m.calls.length,0);
});
test('registry or pull failures stop immediately',()=>{
  const f=fixture();
  for(const [outputs,calls,visible] of [[['sha256:'+'e'.repeat(64)],1,false],[[digest,{status:1,stderr:'private'}],2,true]]){
    const m=mock(outputs);
    const r=rehearseRecoveryImage(f.receipt,f.expected,env,m.run);
    assert.equal(r.status,'UNRESOLVED');
    assert.equal(r.manifestVisible,visible);
    assert.equal(r.imagePulled,false);
    assert.equal(m.calls.length,calls);
  }
});
test('metadata mismatch stops before starting even an offline probe',()=>{
  const f=fixture();
  for(const patch of [{Id:'invalid'},{Os:'windows'},{Architecture:'arm64'},{RepoDigests:[]},
    {Config:{...f.metadata.Config,User:'root'}},
    {Config:{...f.metadata.Config,Volumes:{'/data':{}}}},
    {Config:{...f.metadata.Config,Labels:{}}},
  ]){
    const m=mock([digest,'pulled',JSON.stringify({...f.metadata,...patch})]);
    const r=rehearseRecoveryImage(f.receipt,f.expected,env,m.run);
    assert.equal(r.status,'UNRESOLVED');
    assert.equal(r.imagePulled,true);
    assert.equal(m.calls.length,3);
  }
});
test('invalid offline output or timeout never confirms restore',()=>{
  const f=fixture('worker');
  for(const value of [{status:1}, {status:0,stdout:'{}'},
    {status:0,stdout:JSON.stringify({component:'worker',status:'VERIFIED_LOCAL',buildId:'e'.repeat(40),bundleSha256:'d'.repeat(64)})},
    {status:null,signal:'SIGTERM'}]){
    const m=mock([...f.outputs.slice(0,3),value]);
    const r=rehearseRecoveryImage(f.receipt,f.expected,env,m.run);
    assert.equal(r.status,'UNRESOLVED');
    assert.equal(r.offlineIdentityVerified,false);
    assert.equal(r.rollbackAuthorized,false);
  }
});

test('rehearsal workflow remains explicit, read-only and hosted, with exact attempt before download',()=>{
  const workflow=readFileSync('.github/workflows/rehearse-offhost-image-recovery.yml','utf8');
  assert.match(workflow,/^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(workflow,/^  (push|schedule|pull_request|workflow_run|repository_dispatch):/m);
  assert.match(workflow,/runs-on: ubuntu-latest/);
  assert.match(workflow,/packages: read/);
  assert.doesNotMatch(workflow,/packages: write|docker push|docker service|docker stack|EASYPANEL_WEBHOOK|prisma migrate/);
  const approval=workflow.indexOf('Require independent approval of historical revision and digest');
  const run=workflow.indexOf('Confirm exact successful publication workflow attempt');
  const download=workflow.indexOf('uses: actions/download-artifact@v4');
  const login=workflow.indexOf('docker login ghcr.io');
  const rehearsal=workflow.indexOf('node scripts/ci/recovery-image-rehearsal.mjs --rehearse-isolated-image');
  assert.ok(approval>0&&run>approval&&download>run&&login>download&&rehearsal>login);
  assert.ok(workflow.includes('OFFHOST_REHEARSAL_APPROVED_DIGEST == inputs.digest'));
  assert.ok(workflow.includes('OFFHOST_REHEARSAL_APPROVED_SHA == inputs.build_sha'));
  assert.ok(workflow.includes('String(r.run_attempt)!==e.runAttempt'));
  assert.ok(workflow.includes('r.path!==".github/workflows/prepare-offhost-image.yml"'));
});

test('recovery and publication probes share the exact worker verification program and actual image users',()=>{
  const shell=readFileSync('scripts/ci/verify-worker-image-offline.sh','utf8');
  const start="--input-type=module -e '";
  const end="' >/dev/null 2>&1; then";
  assert.equal(shell.split(start).length,2);
  const probe=shell.split(start)[1].split(end)[0];
  assert.equal(workerOfflineProbe,probe);
  assert.match(probe,/process\.getuid\(\) > 0/);
  assert.match(probe,/assert\.equal\(info\.uid, 0\)/);
  assert.match(probe,/assert\.equal\(info\.mode & 0o022, 0\)/);
  for(const [component,path] of [['frontend','Dockerfile'],['api','Dockerfile.api'],['worker','Dockerfile.worker']]){
    const dockerfile=readFileSync(path,'utf8');
    const users=[...dockerfile.matchAll(/^USER (\S+)$/gm)];
    assert.ok(users.length);
    assert.equal(users.at(-1)[1],fixture(component).metadata.Config.User);
  }
  const web=readFileSync('scripts/ci/web-image-identity.mjs','utf8');
  assert.ok(web.includes("console.log('Offline component identity confirmed.');"));
});

test('publication receipt artifact naming and filename match recovery consumer',()=>{
  const producer=readFileSync('.github/workflows/prepare-offhost-image.yml','utf8');
  const consumer=readFileSync('.github/workflows/rehearse-offhost-image-recovery.yml','utf8');
  const artifact=source=>source.split('\n').find(line=>line.trim().startsWith('name: offhost-publication-'))?.trim();
  assert.equal(artifact(producer),'name: offhost-publication-${{ inputs.component }}-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}');
  assert.equal(artifact(consumer),'name: offhost-publication-${{ inputs.component }}-${{ inputs.build_sha }}-${{ inputs.publication_run_id }}-${{ inputs.publication_attempt }}');
  assert.ok(producer.includes('$receipt_dir/publication-receipt.json'));
  assert.ok(consumer.includes('$RUNNER_TEMP/recovery-receipt/publication-receipt.json'));
});
