import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { inspectManifest, inspectBuild, verifyPackagedBuild } from './inspect-server-actions.mjs';
const target = '00' + 'a'.repeat(40);
const other = '00' + 'b'.repeat(40);
const secret = 'SYNTHETIC_PRIVATE_KEY';
const manifest = { node: { [target]: { workers: { private: 'SYNTHETIC_PRIVATE_WORKER' } } }, edge: {}, encryptionKey: secret };

test('finds action without returning IDs, worker metadata or key', () => {
  const result = inspectManifest(manifest, target);
  assert.equal(result.requestedActionPresent, true);
  assert.equal(result.node.count, 1);
  assert.equal(result.edge.count, 0);
  assert.equal(result.encryptionKeyPresent, true);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_PRIVATE/);
  assert.ok(!JSON.stringify(result).includes(target));
});
test('missing action is a valid negative result; edge action is detected', () => {
  assert.equal(inspectManifest(manifest, other).requestedActionPresent, false);
  assert.equal(inspectManifest({ node: {}, edge: { [target]: {} } }, target).edge.requestedActionPresent, true);
});
test('fingerprint ignores insertion order and key values, detects different action sets', () => {
  const a = { node: { [target]: {}, [other]: {} }, edge: {}, encryptionKey: secret };
  const b = { node: { [other]: {}, [target]: {} }, edge: {}, encryptionKey: 'OTHER' };
  assert.equal(inspectManifest(a, target).actionIdSetFingerprint, inspectManifest(b, target).actionIdSetFingerprint);
  assert.notEqual(inspectManifest(a, target).actionIdSetFingerprint, inspectManifest(manifest, target).actionIdSetFingerprint);
});
test('rejects malformed manifests and input without printing raw values', () => {
  assert.throws(() => inspectManifest(manifest, secret), /invalid_action_id/);
  assert.throws(() => inspectManifest({ node: { [secret]: {} }, edge: {} }, target), /unexpected_action_id_format/);
  assert.throws(() => inspectManifest({ node: {} }, target), /invalid_manifest_group/);
});
test('reads actual manifest path and fails closed for malformed or missing files', () => {
  const root = mkdtempSync(join(tmpdir(), 'server-action-diagnostic-'));
  try {
    assert.throws(() => inspectBuild(root, target), /manifest_unavailable/);
    mkdirSync(join(root, '.next/server'), { recursive: true });
    const path = join(root, '.next/server/server-reference-manifest.json');
    writeFileSync(path, JSON.stringify(manifest));
    assert.equal(inspectBuild(root, target).requestedActionPresent, true);
    writeFileSync(path, secret);
    const cli = spawnSync(process.execPath, ['inspect-server-actions.mjs', target, root], { cwd: new URL('.', import.meta.url), encoding: 'utf8' });
    assert.equal(cli.status, 1);
    assert.doesNotMatch(cli.stderr, /SYNTHETIC_PRIVATE/);
    assert.match(cli.stderr, /manifest_unavailable_or_invalid_json/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function withPackage(fn) {
  const root = mkdtempSync(join(tmpdir(), 'server-action-package-'));
  try {
    const packaged = join(root, 'standalone');
    const write = (dir, value) => {
      mkdirSync(join(dir, '.next/server'), { recursive: true });
      writeFileSync(join(dir, '.next/server/server-reference-manifest.json'), JSON.stringify(value));
    };
    write(root, manifest);
    fn(root, packaged, value => write(packaged, value));
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('packaged build must preserve action IDs and encryption key without disclosing either', () => {
  withPackage((root, packaged, write) => {
    write(manifest);
    const report = verifyPackagedBuild(root, packaged);
    assert.deepEqual(report, { schema: 1, packagedActionSetMatches: true, packagedEncryptionKeyMatches: true, nodeCount: 1, edgeCount: 0 });
    assert.doesNotMatch(JSON.stringify(report), /SYNTHETIC_PRIVATE/);
    assert.ok(!JSON.stringify(report).includes(target));
  });
});

test('rejects a missing package, missing key, changed key or changed action set', () => {
  withPackage((root, packaged, write) => {
    assert.throws(() => verifyPackagedBuild(root, packaged), /manifest_unavailable/);
    write({ ...manifest, encryptionKey: '' });
    assert.throws(() => verifyPackagedBuild(root, packaged), /missing_encryption_key/);
    write({ ...manifest, encryptionKey: 'OTHER_SYNTHETIC_KEY' });
    assert.throws(() => verifyPackagedBuild(root, packaged), /packaged_encryption_key_mismatch/);
    write({ ...manifest, node: { [other]: {} } });
    assert.throws(() => verifyPackagedBuild(root, packaged), /packaged_action_set_mismatch/);
    const cli = spawnSync(process.execPath, ['inspect-server-actions.mjs', '--verify-package', root, packaged], { cwd: new URL('.', import.meta.url), encoding: 'utf8' });
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /packaged_action_set_mismatch/);
    assert.doesNotMatch(cli.stderr, /SYNTHETIC_PRIVATE|OTHER_SYNTHETIC_KEY/);
  });
});

// The native Easypanel build does not execute GitHub's workflow steps.
const dockerGate = 'RUN node scripts/ci/inspect-server-actions.mjs --verify-package . .next/standalone';
function assertNativeBuildGate(dockerfile) {
  const lines = dockerfile.split(/\r?\n/).map(line => line.trim());
  const builder = lines.findIndex(line => /^FROM\s+\S+\s+AS\s+builder$/i.test(line));
  const runner = lines.findIndex(line => /^FROM\s+\S+\s+AS\s+runner$/i.test(line));
  const build = lines.findIndex(line => line === 'RUN npm run build' || line === 'RUN node scripts/ci/build-next.mjs');
  const gate = lines.indexOf(dockerGate);
  assert.ok(builder >= 0 && builder < build && build < gate && gate < runner,
    'Native Docker build must verify its standalone artifact before packaging');
  assert.equal(lines.filter(line => line === dockerGate).length, 1);
}

test('native Dockerfile has an unconditional builder-stage Next build and Server Action gate', () => {
  const dockerfile = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
  assertNativeBuildGate(dockerfile);
});

test('native build guard detects removed, commented or failure-masked verification', () => {
  const dockerfile = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
  for (const replacement of ['', '# ' + dockerGate, dockerGate + ' || true']) {
    assert.throws(() => assertNativeBuildGate(dockerfile.replace(dockerGate, replacement)),
      /Native Docker build must verify/);
  }
});
