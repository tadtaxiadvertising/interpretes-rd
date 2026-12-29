import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { verifiedImageReference, verifyPublicationImageIdentity, createPublicationReceipt } from './verify-published-image-digest.mjs';
import { validatePublicBuildInputs } from './validate-public-build-inputs.mjs';

const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
const bash = process.platform === 'win32' && existsSync(gitBash) ? gitBash : 'bash';
const shellPath = bash === gitBash
  ? spawnSync(bash, ['-c', 'cygpath -pu "$PATH"'], { encoding: 'utf8' }).stdout.trim()
  : (process.env.PATH ?? '');
const readText = path => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const workflow = readText('.github/workflows/prepare-offhost-image.yml');
const script = readText('scripts/ci/build-image-offhost.sh');
const toBashPath = value => {
  if (bash === 'bash') return value;
  const result = spawnSync(bash, ['-c', 'cygpath -u "$1"', 'path-convert', value], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : value;
};

test('off-host builds can only be manually requested, never pushed or scheduled', () => {
  assert.match(workflow, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(workflow, /^  (push|pull_request|schedule|repository_dispatch|workflow_run):/m);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /CONFIRMO_COMPILACION_FUERA_DEL_VPS/);
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.doesNotMatch(workflow, /runs-on: self-hosted/);
});

test('production endpoint and database secrets cannot enter either workflow job', () => {
  for (const sensitive of [
    'EASYPANEL_WEBHOOK', 'DIRECT_URL', 'DATABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY',
    'ssh ', 'kubectl ', 'docker service ', 'docker stack ', 'prisma migrate',
  ]) {
    assert.ok(!workflow.includes(sensitive), 'Unexpected production operation: ' + sensitive);
    assert.ok(!script.includes(sensitive), 'Unexpected builder operation: ' + sensitive);
  }
});

test('build-only job has no package write permission; publish is explicitly opt-in', () => {
  const build = workflow.split('  build-only:\n')[1]?.split('  publish-ghcr:\n')[0];
  const publish = workflow.split('  publish-ghcr:\n')[1];
  assert.ok(build && publish);
  assert.match(build, /inputs\.mode == 'build-only'/);
  assert.doesNotMatch(build, /packages: write|docker push|docker login/);
  assert.match(publish, /inputs\.mode == 'publish-ghcr'/);
  assert.match(publish, /packages: write/);
  assert.match(publish, /docker login ghcr\.io/);
  assert.match(publish, /docker push "\$OFFHOST_IMAGE"/);
  assert.doesNotMatch(workflow, /:latest\b/);
});

test('builder enforces GitHub-hosted runner and precise SHA before Docker work', () => {
  const sourceGuard = script.indexOf('RUNNER_ENVIRONMENT');
  const refGuard = script.indexOf('refs/heads/main');
  const dockerBuild = script.indexOf('docker build');
  assert.ok(sourceGuard >= 0 && refGuard > sourceGuard && dockerBuild > refGuard);
  assert.match(script, /github-hosted/);
  assert.match(script, /sha-\$\{GITHUB_SHA,,\}/);
  const result = spawnSync(bash, ['scripts/ci/build-image-offhost.sh', 'frontend'], {
    env: { PATH: shellPath, GITHUB_ACTIONS: 'true',
      RUNNER_ENVIRONMENT: 'self-hosted', GITHUB_REF: 'refs/heads/main',
      GITHUB_SHA: 'a'.repeat(40), GITHUB_REPOSITORY: 'test/example' },
    encoding: 'utf8',
    timeout: 2000,
  });
  assert.equal(result.status, 78);
  // GitHub workflow command diagnostics are emitted on stdout.
  assert.match(result.stdout + result.stderr, /refusing self-hosted\/VPS execution/);
});

test('frontend image configuration uses public build variables and fails closed if absent', () => {
  for (const key of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_API_URL']) {
    assert.ok(script.includes(key), key);
  }
  // Secret-backed public inputs reduce accidental disclosure in step metadata
  // before shell-side validation. No unmasked repository-variable fallback.
  assert.doesNotMatch(workflow, /vars\.RELEASE_NEXT_PUBLIC_/);
  for (const key of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_API_URL', 'NEXT_PUBLIC_APP_ROLE']) {
    const line = key + ": ${{ inputs.component == 'frontend' && secrets.RELEASE_" + key + " || '' }}";
    assert.equal(workflow.split(line).length - 1, 2, key);
    const assignments = workflow.split('\n').filter(value => value.trimStart().startsWith(key + ':'));
    assert.equal(assignments.length, 2, key);
    for (const assignment of assignments) assert.equal(assignment.trim(), line, key);
  }
});

test('off-host image identity includes checked-out SHA and unique workflow attempt', () => {
  const checkoutGuard = script.indexOf('bash scripts/ci/verify-offhost-checkout.sh');
  assert.ok(checkoutGuard > script.indexOf('node scripts/ci/verify-offhost-release-gate.mjs'));
  assert.ok(checkoutGuard < script.indexOf('docker build'));
  assert.ok(script.includes('sha-${GITHUB_SHA,,}-run-${GITHUB_RUN_ID}-attempt-${GITHUB_RUN_ATTEMPT}'));
  assert.ok(script.includes('Missing valid build run identity.'));
});

test('registry digest evidence matches exactly one push receipt and the inspected manifest', () => {
  const tag = 'sha-' + 'a'.repeat(40) + '-run-123-attempt-1';
  const repo = 'ghcr.io/test/example-api';
  const image = repo + ':' + tag;
  const digest = 'sha256:' + 'b'.repeat(64);
  const receipt = tag + ': digest: ' + digest + ' size: 1234';
  assert.equal(verifiedImageReference(image, 'layer: Pushed\n' + receipt + '\n', digest), repo + '@' + digest);
  for (const [ref, log, remote] of [
    [image, receipt, 'sha256:' + 'c'.repeat(64)],
    [image, receipt + '\n' + receipt, digest],
    [image, 'latest: digest: ' + digest + ' size: 1234', digest],
    [image, '', digest],
    [repo + ':latest', receipt, digest],
    [image, receipt, 'unverified'],
  ]) assert.throws(() => verifiedImageReference(ref, log, remote));
  assert.match(workflow, /docker buildx imagetools inspect/);
  assert.match(workflow, /verify-published-image-digest\.mjs/);
});

test('public build input format rejects private keys, malformed JWTs and embedded credentials', () => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: 'https://project.example.invalid',
    NEXT_PUBLIC_API_URL: 'https://api.example.invalid/',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_syntheticFixture123456',
    NEXT_PUBLIC_APP_ROLE: 'admin',
  };
  const jwt = role => Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url') + '.' +
    Buffer.from(JSON.stringify({role})).toString('base64url') + '.' + Buffer.alloc(32, 1).toString('base64url');
  assert.equal(validatePublicBuildInputs(env), 'APPROVED_FORMAT');
  assert.equal(validatePublicBuildInputs({...env,NEXT_PUBLIC_SUPABASE_ANON_KEY:jwt('anon')}), 'APPROVED_FORMAT');
  const syntheticSecretKey = ['sb', 'secret', 'x'.repeat(24)].join('_');
  for (const key of [syntheticSecretKey, jwt('service_role'), jwt('authenticated'), 'invalid', env.NEXT_PUBLIC_SUPABASE_ANON_KEY+'\n']) {
    assert.equal(validatePublicBuildInputs({...env,NEXT_PUBLIC_SUPABASE_ANON_KEY:key}), 'INVALID_PUBLIC_SUPABASE_KEY');
  }
  for (const url of ['http://api.example.invalid','https://user:fixture-secret@api.example.invalid','https://api.example.invalid/?token=fixture-secret','https://api.example.invalid/private','https://api.example.invalid/\n']) {
    assert.equal(validatePublicBuildInputs({...env,NEXT_PUBLIC_API_URL:url}), 'INVALID_API_ORIGIN');
  }
  assert.equal(validatePublicBuildInputs({...env,NEXT_PUBLIC_APP_ROLE:'role\n'}), 'INVALID_PUBLIC_APP_ROLE');
  assert.ok(script.indexOf('node scripts/ci/validate-public-build-inputs.mjs') < script.indexOf('node scripts/ci/verify-offhost-release-gate.mjs'));
  const denied = spawnSync(bash, ['scripts/ci/build-image-offhost.sh', 'frontend'], {
    env: { ...env, NEXT_PUBLIC_SUPABASE_ANON_KEY:syntheticSecretKey,
      PATH: shellPath, GITHUB_ACTIONS:'true', RUNNER_ENVIRONMENT:'github-hosted',
      GITHUB_REF:'refs/heads/main', GITHUB_SHA:'a'.repeat(40), GITHUB_REPOSITORY:'test/example' },
    encoding:'utf8', timeout:5000,
  });
  assert.equal(denied.status,78);
  assert.match(denied.stdout+denied.stderr,/INVALID_PUBLIC_SUPABASE_KEY/);
  assert.doesNotMatch(denied.stdout+denied.stderr,/syntheticFixture|example\.invalid/);
});

test('checkout guard rejects modified, staged, untracked, ignored and wrong-revision contexts without paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'offhost-checkout-fixture-'));
  const guard = resolve('scripts/ci/verify-offhost-checkout.sh');
  const gitEnv = { PATH: process.env.PATH ?? '', HOME: root, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', LC_ALL: 'C' };
  const shellEnv = { ...gitEnv, PATH: shellPath, HOME: toBashPath(root) };
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: root, env: gitEnv, encoding: 'utf8', timeout: 5000 });
    assert.equal(r.status, 0, 'Synthetic fixture Git command failed');
    return r.stdout.trim();
  };
  const run = (sha, cwd = root) => spawnSync(bash, [guard, sha], {
    cwd, env: shellEnv, encoding: 'utf8', timeout: 5000,
  });
  const denied = (r, code) => {
    assert.equal(r.status, 78);
    assert.ok((r.stdout + r.stderr).includes(code));
    assert.doesNotMatch(r.stdout + r.stderr, /fixture-private|synthetic-private-value/);
  };
  try {
    git('init','-q');
    writeFileSync(join(root,'.gitignore'), 'fixture-private-*\n');
    writeFileSync(join(root,'tracked.txt'), 'initial\n');
    git('add','.');
    git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','synthetic');
    const sha = git('rev-parse','HEAD');
    assert.equal(run(sha).status, 0);
    denied(run('a'.repeat(40)), 'SHA_MISMATCH');
    denied(run('invalid'), 'INVALID_SHA');

    writeFileSync(join(root,'tracked.txt'), 'synthetic-private-value\n');
    denied(run(sha), 'DIRTY_CHECKOUT');
    git('add','tracked.txt');
    denied(run(sha), 'DIRTY_CHECKOUT');
    git('restore','--staged','--worktree','tracked.txt');

    writeFileSync(join(root,'fixture-untracked.txt'), 'synthetic-private-value\n');
    denied(run(sha), 'DIRTY_CHECKOUT');
    rmSync(join(root,'fixture-untracked.txt'));
    writeFileSync(join(root,'fixture-private-ignored'), 'synthetic-private-value\n');
    denied(run(sha), 'DIRTY_CHECKOUT');
    rmSync(join(root,'fixture-private-ignored'));
    mkdirSync(join(root,'fixture-private-directory'));
    writeFileSync(join(root,'fixture-private-directory','data'), 'synthetic-private-value\n');
    denied(run(sha), 'DIRTY_CHECKOUT');
    denied(run(sha,join(root,'fixture-private-directory')), 'NOT_REPOSITORY_ROOT');
    rmSync(join(root,'fixture-private-directory'), { recursive: true });
    assert.equal(run(sha).status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('both manual jobs require recovery approval for the exact SHA before checkout and secret inputs', () => {
  const jobs = [workflow.split('  build-only:\n')[1]?.split('  publish-ghcr:\n')[0], workflow.split('  publish-ghcr:\n')[1]];
  assert.equal(jobs.length, 2);
  for (const job of jobs) {
    const guard = job.indexOf('Require explicit incident recovery approval for this SHA');
    const checkout = job.indexOf('Checkout reviewed main');
    const build = job.indexOf('Build selected Docker image on GitHub infrastructure');
    assert.ok(guard >= 0 && guard < checkout && checkout < build);
    assert.ok(job.includes('OFFHOST_RECOVERY_APPROVED: ${{ vars.OFFHOST_RECOVERY_APPROVED_SHA == github.sha }}'));
    const guardBlock = job.slice(guard, checkout);
    const body = guardBlock.split('        run: |\n')[1]?.split('      - name:')[0];
    assert.ok(body);
    const shell = body.split('\n').map(line => line.slice(10)).join('\n');
    for (const [value, expected] of [['true', 0], ['false', 78], ['', 78], ['TRUE', 78], ['synthetic-private-value', 78]]) {
      const r = spawnSync(bash, ['-c', shell], {
        env: { PATH: shellPath, OFFHOST_RECOVERY_APPROVED: value }, encoding: 'utf8', timeout: 5000,
      });
      assert.equal(r.status, expected);
      assert.doesNotMatch(r.stdout + r.stderr, /synthetic-private-value/);
    }
  }
});

test('publication identity is bound to the selected component, repository, SHA and run attempt', () => {
  const env = {
    GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted',
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'Test/Example', GITHUB_SHA: 'A'.repeat(40),
    GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', COMPONENT: 'api',
  };
  const image = 'ghcr.io/test/example-api:sha-' + 'a'.repeat(40) + '-run-123-attempt-1';
  assert.equal(verifyPublicationImageIdentity(image, env), image);
  for (const component of ['frontend', 'api', 'worker']) {
    const ref = image.replace('example-api:', 'example-' + component + ':');
    assert.equal(verifyPublicationImageIdentity(ref, {...env, COMPONENT: component}), ref);
  }
  for (const bad of [
    image.replace('example-api:', 'example-worker:'),
    image.replace('test/example', 'other/example'),
    image.replace('a'.repeat(40), 'b'.repeat(40)),
    image.replace('run-123', 'run-124'),
    image.replace('attempt-1', 'attempt-2'),
    image + '\n', image.split(':')[0] + ':latest', undefined,
  ]) assert.throws(() => verifyPublicationImageIdentity(bad, env), /PUBLICATION_IMAGE_MISMATCH/);
  for (const changes of [
    { COMPONENT: 'invalid' }, { GITHUB_RUN_ATTEMPT: '01' },
    { GITHUB_SHA: '' }, { GITHUB_REPOSITORY: 'invalid' },
    { GITHUB_EVENT_NAME: 'push' }, { GITHUB_REF: 'refs/heads/feature' },
    { RUNNER_ENVIRONMENT: 'self-hosted' }, { GITHUB_ACTIONS: 'false' },
  ]) assert.throws(() => verifyPublicationImageIdentity(image, {...env, ...changes}), /INVALID_PUBLICATION_CONTEXT/);
  const cli = (ref) => spawnSync(process.execPath,
    ['scripts/ci/verify-published-image-digest.mjs', '--check-image', ref],
    { env, encoding: 'utf8', timeout: 5000 });
  assert.equal(cli(image).status, 0);
  const denied = cli('synthetic-private-value');
  assert.equal(denied.status, 78);
  assert.doesNotMatch(denied.stdout + denied.stderr, /synthetic-private-value/);
});

test('publication checks exact image identity before registry authentication and before push', () => {
  const preflight = workflow.indexOf('Verify selected publication image identity');
  const login = workflow.indexOf('Authenticate only to GitHub Container Registry');
  const publish = workflow.indexOf('Publish SHA-tagged image to GHCR only');
  const push = workflow.indexOf('docker push "$OFFHOST_IMAGE"');
  assert.ok(preflight > 0 && login > preflight && publish > login && push > publish);
  const command = 'node scripts/ci/verify-published-image-digest.mjs --check-image "$OFFHOST_IMAGE"';
  assert.ok(workflow.slice(preflight, login).includes(command));
  assert.ok(workflow.slice(publish, push).includes(command));
  const component = "COMPONENT: ${{ inputs.component }}";
  assert.ok(workflow.slice(preflight, login).includes(component));
  assert.ok(workflow.slice(publish, push).includes(component));
});

test('every worker image build path verifies the same image offline before reporting success', () => {
  const main = readText('.github/workflows/deploy.yml');
  const smoke = readText('.github/workflows/worker-image-smoke.yml');
  for (const [source, tag] of [[main, 'ci'], [smoke, 'smoke']]) {
    const build = source.indexOf('--tag roleplay-audio-worker:' + tag);
    const verify = source.indexOf('bash scripts/ci/verify-worker-image-offline.sh roleplay-audio-worker:' + tag + ' "$GITHUB_SHA"');
    assert.ok(build >= 0 && verify > build);
  }
  const verify = script.indexOf('bash scripts/ci/verify-worker-image-offline.sh "$image" "$GITHUB_SHA"');
  assert.ok(verify > script.lastIndexOf('docker build'));
  assert.ok(verify < script.indexOf('Build completed on GitHub-hosted runner'));
});

test('offline worker image verifier rejects invalid arguments and any failed Docker probe', () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-probe-fixture-'));
  const verifier = resolve('scripts/ci/verify-worker-image-offline.sh');
  const record = join(dir, 'arguments.json');
  const docker = join(dir, 'docker');
  try {
    writeFileSync(docker, '#!/usr/bin/env node\n' +
      'require("node:fs").writeFileSync(process.env.RECORD,JSON.stringify(process.argv.slice(2)));' +
      'process.exit(Number(process.env.FIXTURE_STATUS));\n');
    chmodSync(docker, 0o700);
    const fixturePath = toBashPath(dir);
    const nodePath = toBashPath(dirname(process.execPath));
    const run = (args, status) => spawnSync(bash, [verifier, ...args], {
      env: { PATH: `${fixturePath}:${nodePath}:/usr/bin:/bin`, RECORD: record, FIXTURE_STATUS: String(status) },
      encoding: 'utf8', timeout: 5000,
    });
    for (const args of [[], ['--privileged', 'a'.repeat(40)], ['worker:ci', 'bad-sha']]) {
      assert.equal(run(args, 0).status, 78);
      assert.throws(() => readFileSync(record));
    }
    const args = ['worker:ci', 'a'.repeat(40)];
    assert.equal(run(args, 0).status, 0);
    const actual = JSON.parse(readFileSync(record, 'utf8'));
    assert.deepEqual(actual.slice(0, 5), ['run', '--rm', '--pull=never', '--network', 'none']);
    assert.ok(actual.includes('--read-only'));
    assert.ok(actual.includes('EXPECTED_BUILD_SHA=' + args[1]));
    assert.ok(actual.includes('DATABASE_URL='));
    assert.ok(actual.includes('SUPABASE_SERVICE_ROLE_KEY='));
    assert.equal(actual[actual.indexOf('--entrypoint') + 1], 'node');
    assert.equal(actual[actual.indexOf('--entrypoint') + 2], args[0]);
    const failed = run(args, 1);
    assert.equal(failed.status, 78);
    assert.match(failed.stdout, /identity not confirmed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('publication receipt binds exact component, revision, run, attempt and registry digest without private input', () => {
  const env = {
    GITHUB_ACTIONS:'true', RUNNER_ENVIRONMENT:'github-hosted',
    GITHUB_EVENT_NAME:'workflow_dispatch', GITHUB_REF:'refs/heads/main',
    GITHUB_REPOSITORY:'Test/Example', GITHUB_SHA:'A'.repeat(40),
    GITHUB_RUN_ID:'123', GITHUB_RUN_ATTEMPT:'2', COMPONENT:'worker',
    GITHUB_TOKEN:'fixture-private-token',
  };
  const tag = 'sha-' + 'a'.repeat(40) + '-run-123-attempt-2';
  const image = 'ghcr.io/test/example-worker:' + tag;
  const digest = 'sha256:' + 'b'.repeat(64);
  const log = 'fixture-private-log' + String.fromCharCode(10) + tag + ': digest: ' + digest + ' size: 100';
  const expected = {
    schemaVersion:1, evidence:'MATCHING_PUSH_AND_REGISTRY_DIGEST', repository:'test/example',
    component:'worker', buildId:'a'.repeat(40), runId:'123', runAttempt:'2',
    tag:image, digest, reference:'ghcr.io/test/example-worker@' + digest,
    deploymentAuthorized:false, rollbackAuthorized:false,
  };
  assert.deepEqual(createPublicationReceipt(image, log, digest, env), expected);
  assert.doesNotMatch(JSON.stringify(expected), /fixture-private/);
  assert.throws(() => createPublicationReceipt(image, log, 'sha256:' + 'c'.repeat(64), env));
  assert.throws(() => createPublicationReceipt(image, log, digest, {...env,GITHUB_RUN_ATTEMPT:'3'}));
  assert.throws(() => createPublicationReceipt(image, log, digest, {...env,COMPONENT:'api'}));
  const root = mkdtempSync(join(tmpdir(),'publication-receipt-ci-'));
  try {
    const input = join(root,'push.log');
    const output = join(root,'receipt.json');
    writeFileSync(input,log);
    const run = (ref, remote) => spawnSync(process.execPath, [
      'scripts/ci/verify-published-image-digest.mjs','--receipt',ref,input,remote,output,
    ], {env,encoding:'utf8',timeout:5000});
    const failed = run(image,'sha256:'+'c'.repeat(64));
    assert.equal(failed.status,78);
    assert.throws(() => readFileSync(output));
    assert.doesNotMatch(failed.stdout+failed.stderr,/fixture-private/);
    const passed = run(image,digest);
    assert.equal(passed.status,0);
    assert.equal(passed.stdout.trim(),expected.reference);
    assert.deepEqual(JSON.parse(readFileSync(output,'utf8')),expected);
    assert.equal(run(image,digest).status,78);
    assert.deepEqual(JSON.parse(readFileSync(output,'utf8')),expected);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('only manual publication retains the validated receipt, not the push log', () => {
  const build = workflow.split('  build-only:' + String.fromCharCode(10))[1].split('  publish-ghcr:' + String.fromCharCode(10))[0];
  const publish = workflow.split('  publish-ghcr:' + String.fromCharCode(10))[1];
  assert.ok(!build.includes('actions/upload-artifact'));
  const receipt = publish.indexOf('verify-published-image-digest.mjs --receipt');
  const push = publish.indexOf('docker push "$OFFHOST_IMAGE"');
  const upload = publish.indexOf('actions/upload-artifact@v4');
  assert.ok(push >= 0 && receipt > push && upload > receipt);
  const artifact = publish.slice(upload);
  assert.ok(artifact.includes('path: ' + '$' + '{{ env.OFFHOST_RECEIPT_PATH }}'));
  assert.ok(artifact.includes('if-no-files-found: error'));
  assert.ok(artifact.includes('retention-days: 90'));
  assert.ok(artifact.includes('github.run_attempt'));
  assert.doesNotMatch(artifact,/push_log|GHCR_TOKEN|GITHUB_TOKEN|always\(\)/);
});
