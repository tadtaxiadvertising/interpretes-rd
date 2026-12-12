import assert from 'node:assert/strict';
import {test} from 'node:test';
import {inspectRecoveryRegistry,readEvidence} from './recovery-registry-manifest.mjs';
import {createPublicationReceipt} from './verify-published-image-digest.mjs';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,chmodSync,rmSync,readFileSync,symlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';

const expected = {
  repository:'tadtaxiadvertising/interpretes-rd',component:'api',buildId:'a'.repeat(40),
  runId:'123',runAttempt:'2',digest:'sha256:'+'b'.repeat(64),
};
const tag = 'sha-'+expected.buildId+'-run-123-attempt-2';
const image = 'ghcr.io/'+expected.repository+'-api';
const receipt = createPublicationReceipt(image+':'+tag,tag+': digest: '+expected.digest+' size: 100',expected.digest,{
  GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_REF:'refs/heads/main',GITHUB_REPOSITORY:expected.repository,GITHUB_SHA:expected.buildId,
  GITHUB_RUN_ID:expected.runId,GITHUB_RUN_ATTEMPT:expected.runAttempt,COMPONENT:expected.component,
});
const unresolved = {status:'UNRESOLVED',manifestLookupVerified:false,layersVerified:false,provenanceVerified:false,deploymentAuthorized:false,rollbackAuthorized:false};
const visible = {...unresolved,status:'MANIFEST_VISIBLE_REVIEW_ONLY',manifestLookupVerified:true};

test('only an exact digest is queried with fixed read-only command and bounded output', () => {
  let calls=0;
  for (const suffix of ['',String.fromCharCode(10),String.fromCharCode(13,10)]) {
    assert.deepEqual(inspectRecoveryRegistry(receipt,expected,(command,args,opts)=>{
      calls++;
      assert.equal(command,'docker');
      assert.deepEqual(args,['buildx','imagetools','inspect','--format','{{.Manifest.Digest}}',image+'@'+expected.digest]);
      assert.equal(opts.shell,false);
      assert.equal(opts.timeout,15000);
      assert.equal(opts.maxBuffer,16384);
      return {status:0,stdout:expected.digest+suffix};
    }),visible);
  }
  assert.equal(calls,3);
});

test('inconsistent receipts and unrelated repositories cannot cause a registry query', () => {
  let calls=0;
  const run=()=>{calls++;return {status:0,stdout:expected.digest};};
  for (const bad of [null,{...receipt,reference:receipt.tag},{...receipt,rollbackAuthorized:true},{...receipt,runAttempt:'3'}])
    assert.deepEqual(inspectRecoveryRegistry(bad,expected,run),unresolved);
  const alternate={...expected,repository:'other/example'};
  const base='ghcr.io/other/example-api';
  assert.deepEqual(inspectRecoveryRegistry({...receipt,...alternate,tag:base+':'+tag,reference:base+'@'+expected.digest},alternate,run),unresolved);
  assert.equal(calls,0);
});

test('failure, timeout, unexpected output and unavailable client remain unresolved without disclosure',()=>{
  const results=[null,{status:1,stdout:expected.digest,stderr:'fixture-private'},
    {status:null,signal:'SIGTERM',stdout:expected.digest},
    {status:0,error:new Error('fixture-private'),stdout:expected.digest},
    {status:0,stdout:'sha256:'+'c'.repeat(64)},
    {status:0,stdout:expected.digest+' '},
    {status:0,stdout:expected.digest+String.fromCharCode(10)+expected.digest},
    {status:0,stdout:'fixture-private'},{status:0,stdout:Buffer.from(expected.digest)}];
  for(const value of results) assert.deepEqual(inspectRecoveryRegistry(receipt,expected,()=>value),unresolved);
  assert.deepEqual(inspectRecoveryRegistry(receipt,expected,()=>{throw new Error('fixture-private');}),unresolved);
});

test('explicit local CLI uses bounded evidence files and cannot run implicitly in CI',()=>{
  const dir=mkdtempSync(join(tmpdir(),'registry-review-fixture-'));
  try {
    const docker=join(dir,'docker'), marker=join(dir,'called');
    const source='#!'+process.execPath+String.fromCharCode(10)+
      'require("node:fs").writeFileSync(process.env.MARKER,"called");process.stdout.write(process.env.DIGEST);';
    writeFileSync(docker,source);chmodSync(docker,0o700);
    const receiptFile=join(dir,'receipt.json'), expectedFile=join(dir,'expected.json');
    writeFileSync(receiptFile,JSON.stringify(receipt));writeFileSync(expectedFile,JSON.stringify(expected));
    const cli=resolve('scripts/ci/recovery-registry-manifest.mjs');
    const run=(args,ci='false')=>spawnSync(process.execPath,[cli,...args],{
      env:{PATH:dir+':'+process.env.PATH,GITHUB_ACTIONS:ci,MARKER:marker,DIGEST:expected.digest},
      encoding:'utf8',timeout:5000,
    });
    const args=['--inspect-registry-read-only',receiptFile,expectedFile];
    assert.equal(run(args,'true').status,78);
    assert.equal(run([receiptFile,expectedFile]).status,78);
    const link=join(dir,'link.json');symlinkSync(receiptFile,link);
    assert.equal(run([args[0],link,expectedFile]).status,78);
    const large=join(dir,'large.json');writeFileSync(large,' '.repeat(16385));
    assert.equal(run([args[0],large,expectedFile]).status,78);
    const duplicate=join(dir,'duplicate.json');
    writeFileSync(duplicate,'{"deploymentAuthorized":true,'+JSON.stringify(receipt).slice(1));
    const rejected=run([args[0],duplicate,expectedFile]);
    assert.equal(rejected.status,78);
    assert.deepEqual(JSON.parse(rejected.stdout),unresolved);
    assert.throws(()=>readFileSync(marker));
    const success=run(args);
    assert.equal(success.status,0);
    assert.deepEqual(JSON.parse(success.stdout),visible);
    assert.equal(readFileSync(marker,'utf8'),'called');
  } finally {rmSync(dir,{recursive:true,force:true});}
});


test('evidence rejects duplicate decoded keys at every object depth',()=>{
  const dir=mkdtempSync(join(tmpdir(),'registry-duplicate-fixture-'));
  try {
    const file=join(dir,'evidence.json');
    for(const raw of [
      '{"digest":"first","digest":"second"}',
      '{"digest":"first","d\\u0069gest":"second"}',
      '{"images":[{"worker":{"digest":1,"digest":2}}]}',
      '{"__proto__":1,"__proto__":2}',
      '{"😀":1,"\\ud83d\\ude00":2}',
    ]){
      writeFileSync(file,raw);
      assert.throws(()=>readEvidence(file),/INVALID_EVIDENCE/);
    }
    const valid='{"digest":"literal \\"digest\\": and { [ ] }","nested":[{"digest":1},{"digest":2}],"other":{"digest":3}}';
    writeFileSync(file,valid);
    assert.deepEqual(readEvidence(file),JSON.parse(valid));
    writeFileSync(file,'{"digest":1,}');
    assert.throws(()=>readEvidence(file),SyntaxError);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
