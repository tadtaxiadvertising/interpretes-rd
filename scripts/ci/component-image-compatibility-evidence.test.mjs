import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectComponentCompatibilityMatrix } from './component-image-compatibility-evidence.mjs';

const components = ['frontend', 'api', 'worker'];
const checks = ['http-contract', 'authentication-session', 'roleplay-start-guard',
  'queue-lease-contract', 'storage-contract', 'rollback-contract'];
const hex = (n, length) => n.toString(16).padStart(length, '0');
const digest = n => 'sha256:' + hex(n, 64);
function fixture() {
  const scope = { scopeId: hex(100, 64), schemaDigest: digest(101),
    configDigest: digest(102), environment: 'isolated-synthetic' };
  const images = Object.fromEntries(components.map((component, i) => [component,
    Object.fromEntries(['previous', 'candidate'].map((version, j) => [version,
      { component, buildId: hex(j + 1, 40), imageDigest: digest(i * 2 + j + 1) }]))]));
  const receipts = Array.from({ length: 8 }, (_, i) => {
    const selection = Object.fromEntries(components.map((component, j) =>
      [component, i & (1 << j) ? 'candidate' : 'previous']));
    return { ...scope, receiptId: hex(i + 200, 64), selection,
      observed: Object.fromEntries(components.map(component =>
        [component, { ...images[component][selection[component]] }])),
      checks: Object.fromEntries(checks.map(check => [check, 'PASS'])) };
  });
  return { ...scope, images, receipts };
}
const blocked = { status: 'UNRESOLVED', completed: 0, required: 8, deploymentAuthorized: false, rollbackAuthorized: false };

test('all eight combinations allow review only, never deployment or rollback', () => {
  const input = fixture();
  input.receipts.reverse();
  assert.deepEqual(inspectComponentCompatibilityMatrix(input),
    { status: 'REVIEW_ONLY', completed: 8, required: 8, deploymentAuthorized: false, rollbackAuthorized: false });
  assert.equal(Object.isFrozen(inspectComponentCompatibilityMatrix(input)), true);
});

for (const [name, mutate] of [
  ['missing combination', x => x.receipts.pop()],
  ['duplicate combination with different receipt', x => {
    x.receipts[7] = { ...x.receipts[0], receiptId: x.receipts[7].receiptId };
  }],
  ['reused receipt identity', x => { x.receipts[7].receiptId = x.receipts[0].receiptId; }],
  ['different schema', x => { x.receipts[3].schemaDigest = digest(900); }],
  ['different configuration', x => { x.receipts[3].configDigest = digest(900); }],
  ['different scope', x => { x.receipts[3].scopeId = hex(900, 64); }],
  ['production environment', x => { x.environment = 'production'; }],
  ['wrong observed component', x => { x.receipts[2].observed.api.component = 'frontend'; }],
  ['wrong observed revision', x => { x.receipts[2].observed.api.buildId = hex(900, 40); }],
  ['wrong observed image digest', x => { x.receipts[2].observed.api.imageDigest = digest(900); }],
  ['mutable image tag', x => { x.images.worker.candidate.imageDigest = 'worker:latest'; }],
  ['same old and new build', x => { x.images.worker.candidate.buildId = x.images.worker.previous.buildId; }],
  ['same digest for distinct components', x => { x.images.worker.candidate.imageDigest = x.images.api.candidate.imageDigest; }],
  ['missing roleplay protection evidence', x => { delete x.receipts[0].checks['roleplay-start-guard']; }],
  ['rollback regression', x => { x.receipts[0].checks['rollback-contract'] = 'FAIL'; }],
  ['pending check', x => { x.receipts[7].checks['storage-contract'] = 'PENDING'; }],
  ['unexpected extra check', x => { x.receipts[7].checks.extra = 'PASS'; }],
  ['invalid scope format', x => { x.scopeId += '\n'; }],
  ['unknown version', x => { x.receipts[0].selection.worker = 'latest'; }],
]) {
  test('rejects ' + name, () => {
    const input = fixture();
    mutate(input);
    assert.deepEqual(inspectComponentCompatibilityMatrix(input), blocked);
  });
}
// Even internally consistent observations cannot certify a mixed release cohort.
for (const version of ['previous', 'candidate']) {
  for (const component of components) {
    test('rejects mixed ' + version + ' cohort in ' + component, () => {
      const input = fixture();
      input.images[component][version].buildId = hex(900, 40);
      for (const receipt of input.receipts) {
        if (receipt.selection[component] === version)
          receipt.observed[component].buildId = hex(900, 40);
      }
      assert.deepEqual(inspectComponentCompatibilityMatrix(input), blocked);
    });
  }
}

for (const [name, mutate] of [
  ['extra root authorization claim', x => { x.deploymentAuthorized = true; }],
  ['extra component', x => { x.images.extra = x.images.api; }],
  ['extra version', x => { x.images.api.latest = x.images.api.candidate; }],
  ['extra image field', x => { x.images.api.candidate.tag = 'latest'; }],
  ['extra receipt claim', x => { x.receipts[0].rollbackAuthorized = true; }],
  ['extra selection', x => { x.receipts[0].selection.extra = 'previous'; }],
  ['extra observation', x => { x.receipts[0].observed.extra = x.receipts[0].observed.api; }],
  ['extra observed identity field', x => { x.receipts[0].observed.api.tag = 'latest'; }],
  ['inherited scope', x => { Object.setPrototypeOf(x, { scopeId: x.scopeId }); delete x.scopeId; }],
  ['inherited image', x => { Object.setPrototypeOf(x.images.api, { previous: x.images.api.previous }); delete x.images.api.previous; }],
  ['nonenumerable extra field', x => { Object.defineProperty(x.receipts[0], 'hidden', { value: true }); }],
  ['symbol field', x => { x.receipts[0].checks[Symbol('extra')] = 'PASS'; }],
  ['sparse receipt array', x => { delete x.receipts[2]; }],
  ['extra array field', x => { x.receipts.extra = true; }],
  ['custom array prototype', x => { Object.setPrototypeOf(x.receipts, Object.create(Array.prototype)); }],
]) {
  test('rejects ' + name, () => {
    const input = fixture();
    mutate(input);
    assert.deepEqual(inspectComponentCompatibilityMatrix(input), blocked);
  });
}

test('rejects accessors without calling them', () => {
  for (const [target, key] of [
    [x => x, 'scopeId'],
    [x => x.receipts, '0'],
    [x => x.images.api.candidate, 'buildId'],
    [x => x.receipts[0].checks, 'http-contract'],
  ]) {
    const input = fixture();
    const object = target(input);
    const original = object[key];
    let calls = 0;
    Object.defineProperty(object, key, { enumerable: true, get() { calls++; return original; } });
    assert.deepEqual(inspectComponentCompatibilityMatrix(input), blocked);
    assert.equal(calls, 0);
  }
});

test('rejects absent or malformed input and never returns private evidence', () => {
  for (const input of [null, {}, { ...fixture(), receipts: null }])
    assert.deepEqual(inspectComponentCompatibilityMatrix(input), blocked);
  const result = JSON.stringify(inspectComponentCompatibilityMatrix(fixture()));
  assert.doesNotMatch(result, /sha256:|scopeId|receiptId|buildId|imageDigest/);
});
