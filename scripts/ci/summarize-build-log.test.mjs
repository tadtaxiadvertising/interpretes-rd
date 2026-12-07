import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { summarizeBuildLog } from './summarize-build-log.mjs';

const executable = fileURLToPath(new URL('./summarize-build-log.mjs', import.meta.url));
const fixture = [
  'Safe build-host memory preflight passed.',
  'Attempted to load @next/swc-linux-x64-gnu',
  'Warning: react-hooks/exhaustive-deps',
  'Warning: jsx-a11y/role-supports-aria-props',
  'Type error: BigInt literals are not available when targeting lower than ES2020.',
  'ERROR: failed to build',
  "Command failed: docker buildx build --build-arg 'DATABASE_URL=postgresql://synthetic-user:fixture-db-value@example.invalid/db'",
  "--build-arg 'GROQ_API_KEY=fixture-provider-value' --build-arg 'AUTH_SECRET=fixture-auth-value'",
  'arbitrary unlabelled fixture-secret-value',
].join('\n');

test('fixed-schema summary detects known signals without reproducing input', () => {
  const result = summarizeBuildLog(fixture);
  assert.deepEqual(result, {
    schemaVersion: 1, rawLogSafeToShare: false,
    possibleCredentialExposure: { dockerBuildArguments: true, databaseConnection: true, privateCredentialNames: true },
    build: { failed: true, typescriptBigIntTarget: true, nativeSwcWarning: true, reactHookWarning: true, accessibilityWarning: true, memoryPreflightPassed: true },
  });
  assert.doesNotMatch(JSON.stringify(result), /fixture-|example\.invalid|synthetic-user/);
});

test('unknown logs never receive a safety certification', () => {
  const result = summarizeBuildLog('unrecognized credential format: fixture-unknown-value');
  assert.equal(result.rawLogSafeToShare, false);
  assert.equal(result.possibleCredentialExposure.privateCredentialNames, false);
  assert.doesNotMatch(JSON.stringify(result), /fixture-unknown-value/);
});

test('CLI emits only fixed structured fields and fails closed on empty or oversized input', () => {
  const run = input => spawnSync(process.execPath, [executable], { input, encoding: 'utf8', timeout: 10000 });
  const good = run(fixture);
  assert.equal(good.status, 0);
  assert.equal(good.stderr, '');
  assert.deepEqual(JSON.parse(good.stdout), summarizeBuildLog(fixture));
  for (const input of ['', 'fixture-oversize-value'.repeat(300000)]) {
    const bad = run(input);
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, '');
    assert.equal(bad.stderr, 'Build log summary unavailable; no raw log emitted.\n');
  }
});
