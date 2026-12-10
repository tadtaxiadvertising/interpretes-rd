import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assessOffhostApproval, REQUIRED_WORKFLOWS, SPECIALIZED_WORKFLOWS, verifyReleaseGate } from './verify-offhost-release-gate.mjs';

const sha = 'a'.repeat(40);
const goodRun = (path, id) => ({
  id, path, event: 'push', head_sha: sha, head_branch: 'main',
  status: 'completed', conclusion: 'success',
});
const allRequired = [...REQUIRED_WORKFLOWS, ...SPECIALIZED_WORKFLOWS];
const passes = allRequired.map((path, index) => goodRun(path, index + 10));
const evidence = (overrides = {}) => ({
  expectedSha: sha, branchSha: sha, workflowRuns: passes, totalCount: passes.length, ...overrides,
});

test('approves the current main SHA only when all eight exact push workflows are green', () => {
  assert.deepEqual(assessOffhostApproval(evidence()), { ok: true, code: 'APPROVED' });
  assert.equal(allRequired.length, 8);
  for (const required of allRequired) {
    assert.equal(assessOffhostApproval(evidence({
      workflowRuns: passes.filter(run => run.path !== required),
      totalCount: passes.length - 1,
    })).code, 'MISSING_CHECK');
  }
});

test('does not treat pending or failed newer attempt as an earlier success', () => {
  for (const conclusion of ['failure', null, 'cancelled']) {
    const newer = {
      ...goodRun(REQUIRED_WORKFLOWS[0], 999), conclusion,
      status: conclusion === null ? 'in_progress' : 'completed',
    };
    assert.equal(assessOffhostApproval(evidence({
      workflowRuns: [...passes, newer], totalCount: passes.length + 1,
    })).code, 'CHECK_NOT_GREEN');
  }
});

test('requires isolated restore evidence independently of all other checks', () => {
  const restore = '.github/workflows/isolated-candidate-backup-restore.yml';
  assert.ok(SPECIALIZED_WORKFLOWS.includes(restore));
  const others = passes.filter(run => run.path !== restore);
  const assess = (...extra) => assessOffhostApproval(evidence({
    workflowRuns: [...others, ...extra], totalCount: others.length + extra.length,
  }));
  assert.equal(others.length, 7);
  assert.equal(assess().code, 'MISSING_CHECK');
  assert.equal(assess({ ...goodRun(restore, 100), event: 'pull_request' }).code, 'MISSING_CHECK');
  assert.equal(assess({ ...goodRun(restore, 100), head_sha: 'b'.repeat(40) }).code, 'MISSING_CHECK');
  assert.equal(assess({ ...goodRun(restore, 100), conclusion: 'failure' }).code, 'CHECK_NOT_GREEN');
  assert.equal(assess(goodRun(restore, 100), { ...goodRun(restore, 101), status: 'queued', conclusion: null }).code, 'CHECK_NOT_GREEN');
  assert.equal(assess(goodRun(restore, 100)).code, 'APPROVED');
});

test('blocks pending or failed specialized checks for the exact main SHA', () => {
  for (const path of SPECIALIZED_WORKFLOWS) {
    const green = goodRun(path, 100);
    const others = passes.filter(run => run.path !== path);
    const makeEvidence = (...extra) => evidence({
      workflowRuns: [...others, ...extra], totalCount: others.length + extra.length,
    });
    assert.equal(assessOffhostApproval(makeEvidence()).code, 'MISSING_CHECK');
    assert.equal(assessOffhostApproval(makeEvidence(green)).code, 'APPROVED');
    for (const conclusion of ['failure', 'cancelled', 'skipped', null]) {
      const newer = { ...green, id: 101, conclusion,
        status: conclusion === null ? 'in_progress' : 'completed' };
      assert.equal(assessOffhostApproval(makeEvidence(green, newer)).code, 'CHECK_NOT_GREEN');
      assert.equal(assessOffhostApproval(makeEvidence(newer, green)).code, 'CHECK_NOT_GREEN');
      assert.equal(assessOffhostApproval(makeEvidence(newer, { ...green, id: 102 })).code, 'APPROVED');
    }
    const failed = { ...green, conclusion: 'failure' };
    for (const unrelated of [
      { ...failed, event: 'pull_request' },
      { ...failed, head_branch: 'feature' },
      { ...failed, head_sha: 'b'.repeat(40) },
    ]) {
      assert.equal(assessOffhostApproval(makeEvidence(unrelated)).code, 'MISSING_CHECK');
      assert.equal(assessOffhostApproval(makeEvidence({ ...unrelated, id: 99, conclusion: 'success' }, failed)).code, 'CHECK_NOT_GREEN');
    }
  }
});

test('rejects moved main, other refs and incomplete/ambiguous results', () => {
  assert.equal(assessOffhostApproval(evidence({ branchSha: 'b'.repeat(40) })).code, 'MAIN_MOVED');
  assert.equal(assessOffhostApproval(evidence({ workflowRuns: [], totalCount: 101 })).code, 'INCOMPLETE_EVIDENCE');
  assert.equal(assessOffhostApproval(evidence({ branchSha: undefined })).code, 'INVALID_SHA');
  for (const changes of [
    { event: 'pull_request' }, { head_branch: 'feature' }, { head_sha: 'b'.repeat(40) },
  ]) {
    const other = passes.map(run => ({ ...run, ...changes }));
    assert.equal(assessOffhostApproval(evidence({ workflowRuns: other })).code, 'MISSING_CHECK');
  }
});

test('rejects truncated, duplicated or malformed GitHub run evidence even with all required checks green', () => {
  for (const overrides of [
    { totalCount: passes.length + 1 },
    { totalCount: passes.length - 1 },
    { workflowRuns: [...passes, passes[0]], totalCount: passes.length + 1 },
    { workflowRuns: [...passes, { ...passes[0], id: 999, head_sha: 123 }], totalCount: passes.length + 1 },
    { workflowRuns: [...passes, null], totalCount: passes.length + 1 },
  ]) {
    assert.deepEqual(assessOffhostApproval(evidence(overrides)), { ok: false, code: 'INCOMPLETE_EVIDENCE' });
  }
});

test('GitHub API is read-only; failed context never attempts network', async () => {
  const env = {
    GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted',
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: sha, GITHUB_REPOSITORY: 'test/example', GITHUB_TOKEN: 'synthetic-only',
  };
  let count = 0;
  const fetchFn = async (url, options) => {
    count++;
    assert.equal(options.headers.Authorization, 'Bearer synthetic-only');
    assert.match(url, /^https:\/\/api\.github\.com\/repos\/test\/example\//);
    return {
      ok: true, json: async () => url.endsWith('/branches/main')
        ? { commit: { sha } }
        : { total_count: passes.length, workflow_runs: passes },
    };
  };
  assert.equal((await verifyReleaseGate(env, fetchFn)).code, 'INVALID_CONTEXT');
  assert.equal(count, 0);
  env.RUNNER_ENVIRONMENT = 'github-hosted';
  assert.deepEqual(await verifyReleaseGate(env, fetchFn), { ok: true, code: 'APPROVED' });
  assert.equal(count, 3);
  let reads = 0;
  const moved = async (url) => ({ ok: true, json: async () => url.endsWith('/branches/main')
    ? { commit: { sha: ++reads === 1 ? sha : 'b'.repeat(40) } }
    : { total_count: passes.length, workflow_runs: passes } });
  assert.deepEqual(await verifyReleaseGate(env, moved), { ok: false, code: 'MAIN_MOVED' });
});

test('builder verifies checks before Docker and publisher rechecks before registry login', () => {
  const workflow = readFileSync('.github/workflows/prepare-offhost-image.yml', 'utf8');
  const script = readFileSync('scripts/ci/build-image-offhost.sh', 'utf8');
  assert.ok(script.indexOf('node scripts/ci/verify-offhost-release-gate.mjs') >= 0);
  assert.ok(script.indexOf('node scripts/ci/verify-offhost-release-gate.mjs') < script.indexOf('docker build'));
  assert.equal((workflow.match(/actions: read/g) || []).length, 2);
  assert.equal((workflow.match(/GITHUB_TOKEN: \$\{\{ github\.token \}\}/g) || []).length, 3);
  const recheck = workflow.indexOf('Recheck approved main SHA before GHCR publication');
  const login = workflow.indexOf('Authenticate only to GitHub Container Registry');
  const push = workflow.indexOf('docker push "$OFFHOST_IMAGE"');
  assert.ok(recheck > 0 && login > recheck && push > login);
  assert.doesNotMatch(workflow, /^  (push|schedule|pull_request):/m);
});

// Inspect a simple, deliberately strict workflow block. Stop at the next
// sibling event or root key, not just the next unindented line.
function readMainPushBlock(source) {
  return source.match(/^  push:\n([\s\S]*?)(?=^ {2}[a-z_]+:|^\S|(?![\s\S]))/m)?.[1]?.trim();
}

test('push block inspection handles sibling event order and rejects filters', () => {
  const pr = '  pull_request:\n    paths:\n      - example\n';
  const push = '  push:\n    branches: [main]\n';
  for (const source of [
    'on:\n' + push + pr + 'permissions:\n  contents: read\n',
    'on:\n' + pr + push + 'permissions:\n  contents: read\n',
    'on:\n' + push + '  workflow_dispatch:\n',
    'on:\n' + push,
  ]) assert.equal(readMainPushBlock(source), 'branches: [main]');
  for (const filter of [
    '    paths: [example]\n',
    '    paths-ignore: [example]\n',
    '    branches-ignore: [example]\n',
    '    # comment\n    paths: [example]\n',
    '  # comment\n    paths: [example]\n',
  ]) assert.notEqual(readMainPushBlock('on:\n' + push + filter + pr), 'branches: [main]');
  assert.equal(readMainPushBlock('on:\n' + pr), undefined);
});

// Guard the scheduling contract as well as the result evaluator.
test('specialized checks run on every main push, with no path or commit-message filter in the push block', () => {
  for (const path of SPECIALIZED_WORKFLOWS) {
    const source = readFileSync(path, 'utf8');
    const push = readMainPushBlock(source);
    assert.ok(push, path);
    assert.equal(push, 'branches: [main]', path);
    assert.match(source, /^  pull_request:\n    paths:/m);
    assert.doesNotMatch(source, /^\s+if:/m);
  }
});
