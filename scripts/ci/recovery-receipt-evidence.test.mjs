import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createPublicationReceipt} from './verify-published-image-digest.mjs';
import {inspectRecoveryReceipt} from './recovery-receipt-evidence.mjs';

const expected = Object.freeze({
  repository:'test/example', component:'api', buildId:'a'.repeat(40),
  runId:'123', runAttempt:'2', digest:'sha256:'+'b'.repeat(64),
});
const env = {
  GITHUB_ACTIONS:'true', RUNNER_ENVIRONMENT:'github-hosted',
  GITHUB_EVENT_NAME:'workflow_dispatch', GITHUB_REF:'refs/heads/main',
  GITHUB_REPOSITORY:expected.repository, GITHUB_SHA:expected.buildId,
  GITHUB_RUN_ID:expected.runId, GITHUB_RUN_ATTEMPT:expected.runAttempt,
  COMPONENT:expected.component,
};
const tag = 'sha-'+expected.buildId+'-run-123-attempt-2';
const receipt = createPublicationReceipt(
  'ghcr.io/test/example-api:'+tag, tag+': digest: '+expected.digest+' size: 100',
  expected.digest, env,
);
const unresolved = {status:'UNRESOLVED',deploymentAuthorized:false,rollbackAuthorized:false,registryAvailabilityVerified:false,provenanceVerified:false};
const review = {...unresolved,status:'REVIEW_ONLY'};

test('accepts the real receipt producer format only as review evidence', () => {
  assert.deepEqual(inspectRecoveryReceipt(JSON.parse(JSON.stringify(receipt)),expected),review);
  assert.ok(Object.isFrozen(inspectRecoveryReceipt(receipt,expected)));
});

test('every externally expected field must match, even for a self-consistent substitute', () => {
  const changes = {
    repository:'other/example', component:'worker', buildId:'c'.repeat(40),
    runId:'124', runAttempt:'3', digest:'sha256:'+'d'.repeat(64),
  };
  for (const [key,value] of Object.entries(changes)) {
    const altered = {...expected,[key]:value};
    const base = 'ghcr.io/'+altered.repository+'-'+altered.component;
    const alternate = {...receipt,...altered,
      tag:base+':sha-'+altered.buildId+'-run-'+altered.runId+'-attempt-'+altered.runAttempt,
      reference:base+'@'+altered.digest};
    assert.deepEqual(inspectRecoveryReceipt(alternate,altered),review,key);
    assert.deepEqual(inspectRecoveryReceipt(alternate,expected),unresolved,key);
  }
});

test('rejects missing, additional, inherited, non-data and non-enumerable fields', () => {
  for (const record of [receipt,expected]) {
    const inspect = value => record === receipt ? inspectRecoveryReceipt(value,expected) : inspectRecoveryReceipt(receipt,value);
    for (const key of Object.keys(record)) {
      const copy = {...record};
      delete copy[key];
      assert.deepEqual(inspect(copy),unresolved,key);
    }
    for (const bad of [null,[],{},Object.create(record),{...record,secret:'fixture-private'},Object.assign({...record},{[Symbol('extra')]:true})]) {
      assert.deepEqual(inspect(bad),unresolved);
    }
    const getter = {...record};
    Object.defineProperty(getter,'repository',{enumerable:true,get(){throw new Error('fixture-private');}});
    assert.deepEqual(inspect(getter),unresolved);
    const hidden = {...record};
    Object.defineProperty(hidden,'repository',{enumerable:false});
    assert.deepEqual(inspect(hidden),unresolved);
  }
});

test('rejects invalid identity syntax, even when both inputs agree', () => {
  for (const [key,values] of Object.entries({
    repository:['TEST/example','test/../example','./example','test/example'+String.fromCharCode(10),'https://test/example'],
    component:['other','API'],
    buildId:['a'.repeat(39),'A'.repeat(40),'a'.repeat(40)+String.fromCharCode(10)],
    runId:[123,'0','0123','1e3','1'.repeat(21),'123'+String.fromCharCode(10)],
    runAttempt:['0','02',2],
    digest:['sha256:'+'B'.repeat(64),'sha256:'+'b'.repeat(63),'sha256:'+'b'.repeat(64)+String.fromCharCode(10)],
  })) {
    for (const value of values) {
      const exp = {...expected,[key]:value};
      const base = 'ghcr.io/'+exp.repository+'-'+exp.component;
      const doc = {...receipt,...exp,
        tag:base+':sha-'+exp.buildId+'-run-'+exp.runId+'-attempt-'+exp.runAttempt,
        reference:base+'@'+exp.digest};
      assert.deepEqual(inspectRecoveryReceipt(doc,exp),unresolved,key);
    }
  }
});

test('rejects altered schema, evidence, reference, tag or authorization claims', () => {
  for (const changes of [
    {schemaVersion:2},{schemaVersion:'1'},{evidence:'UNVERIFIED'},
    {reference:receipt.tag},{reference:receipt.reference+String.fromCharCode(10)},
    {tag:'ghcr.io/test/example-api:latest'},
    {deploymentAuthorized:true},{rollbackAuthorized:true},{rollbackAuthorized:'false'},
  ]) assert.deepEqual(inspectRecoveryReceipt({...receipt,...changes},expected),unresolved);
});

test('malformed values cannot be reflected in result or authorize a rollback', () => {
  const bad = new Proxy({}, {ownKeys(){throw new Error('fixture-private');}});
  assert.deepEqual(inspectRecoveryReceipt(bad,expected),unresolved);
  assert.doesNotMatch(JSON.stringify(inspectRecoveryReceipt({...receipt,reference:'fixture-private'},expected)),/fixture-private/);
});
