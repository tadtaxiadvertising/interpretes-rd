import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, chmodSync, renameSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { collectWebImageIdentity, verifyWebImageIdentity, collectCompiledTree } from './web-image-identity.mjs';

function makeFrontendTree(root) {
  mkdirSync(join(root, '.next/server'), { recursive: true });
  mkdirSync(join(root, '.next/static'), { recursive: true });
  writeFileSync(join(root, '.next/BUILD_ID'), 'synthetic-build');
  writeFileSync(join(root, '.next/server/chunk.js'), 'server fixture');
  writeFileSync(join(root, '.next/static/chunk.js'), 'static fixture');
}

test('web identity uses the selected entry file and rejects mismatched evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'web-identity-ci-'));
  const sha = 'a'.repeat(40);
  try {
    makeFrontendTree(root);
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'server.js'), 'throw new Error("never execute");');
    writeFileSync(join(root, 'dist/server.js'), 'throw new Error("never execute API");');
    writeFileSync(join(root, 'dist/build-revision.json'), JSON.stringify({ buildId: sha }));
    for (const component of ['frontend', 'api']) {
      const manifest = collectWebImageIdentity(component, sha.toUpperCase(), root);
      assert.equal(manifest.buildId, sha);
      assert.match(manifest.entrySha256, /^[a-f0-9]{64}$/);
      assert.equal(verifyWebImageIdentity(component, sha, root, manifest), true);
      for (const bad of [null, 'b'.repeat(40), sha + '\n', 'invalid'])
        assert.equal(verifyWebImageIdentity(component, bad, root, manifest), false);
      for (const bad of [null, {}, {...manifest, component: 'worker'}, {...manifest, entrySha256: '0'.repeat(64)}])
        assert.equal(verifyWebImageIdentity(component, sha, root, bad), false);
    }
    const frontend = collectWebImageIdentity('frontend', sha, root);
    const api = collectWebImageIdentity('api', sha, root);
    assert.equal(verifyWebImageIdentity('api', sha, root, frontend), false);
    writeFileSync(join(root, 'server.js'), 'changed');
    assert.equal(verifyWebImageIdentity('frontend', sha, root, frontend), false);
    writeFileSync(join(root, 'dist/build-revision.json'), JSON.stringify({buildId: 'b'.repeat(40)}));
    assert.equal(verifyWebImageIdentity('api', sha, root, api), false);
    writeFileSync(join(root, 'dist/build-revision.json'), JSON.stringify({buildId: sha}));
    rmSync(join(root, 'dist/server.js'));
    assert.equal(verifyWebImageIdentity('api', sha, root, api), false);
    assert.throws(() => collectWebImageIdentity('__proto__', sha, root));
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test('missing optional build SHA does not turn into verified identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'web-identity-unknown-'));
  try {
    makeFrontendTree(root);
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'server.js'), 'fixture');
    writeFileSync(join(root, 'dist/server.js'), 'fixture');
    writeFileSync(join(root, 'dist/build-revision.json'), '{"buildId":null}');
    for (const component of ['frontend', 'api']) {
      const manifest = collectWebImageIdentity(component, '', root);
      assert.equal(manifest.buildId, null);
      assert.equal(verifyWebImageIdentity(component, '', root, manifest), false);
    }
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test('web probe uses local-only Docker and blocks a failed check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'web-probe-ci-'));
  const record = join(dir, 'args');
  try {
    const docker = join(dir, 'docker');
    writeFileSync(docker, '#!' + process.execPath + '\n' +
      'require("node:fs").writeFileSync(process.env.RECORD,JSON.stringify(process.argv.slice(2)));' +
      'process.exit(Number(process.env.FIXTURE_STATUS));\n');
    chmodSync(docker, 0o700);
    const run = (args, code) => spawnSync('bash', [resolve('scripts/ci/verify-web-image-offline.sh'), ...args], {
      env: { PATH: dir + ':' + process.env.PATH, RECORD: record, FIXTURE_STATUS: String(code) },
      encoding: 'utf8', timeout: 5000,
    });
    for (const args of [[], ['worker', 'api:ci', 'a'.repeat(40)], ['api', '--privileged', 'a'.repeat(40)]]) {
      assert.equal(run(args, 0).status, 78);
      assert.throws(() => readFileSync(record));
    }
    for (const component of ['frontend', 'api']) {
      const args = [component, component + ':ci', 'a'.repeat(40)];
      assert.equal(run(args, 0).status, 0);
      const actual = JSON.parse(readFileSync(record, 'utf8'));
      assert.deepEqual(actual.slice(0, 5), ['run', '--rm', '--pull=never', '--network', 'none']);
      assert.ok(actual.includes('--read-only'));
      assert.ok(actual.includes('JWT_SECRET='));
      assert.deepEqual(actual.slice(-4), [args[1], '/opt/interpreters-image-identity.mjs', 'verify', component]);
      assert.equal(run(args, 1).status, 78);
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('offhost verifies both web components after build and API CI checks its image', () => {
  const script = readFileSync('scripts/ci/build-image-offhost.sh', 'utf8');
  const main = readFileSync('.github/workflows/deploy.yml', 'utf8');
  const verify = script.indexOf('bash scripts/ci/verify-web-image-offline.sh "$component" "$image" "$GITHUB_SHA"');
  assert.ok(verify > script.lastIndexOf('docker build'));
  assert.ok(verify < script.indexOf('Build completed on GitHub-hosted runner'));
  assert.ok(main.indexOf('bash scripts/ci/verify-web-image-offline.sh api interpreters-api:ci "$GITHUB_SHA"') >
    main.indexOf('--tag interpreters-api:ci'));
  for (const [file, component] of [['Dockerfile', 'frontend'], ['Dockerfile.api', 'api']]) {
    const dockerfile = readFileSync(file, 'utf8');
    assert.ok(dockerfile.includes('node /opt/interpreters-image-identity.mjs write ' + component));
  }
});

test('compiled tree detects non-entry changes, additions, removals and renamed files', () => {
  const root = mkdtempSync(join(tmpdir(), 'compiled-tree-ci-'));
  try {
    makeFrontendTree(root);
    writeFileSync(join(root, 'server.js'), 'entry');
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'dist/server.js'), 'api entry');
    writeFileSync(join(root, 'dist/build-revision.json'), JSON.stringify({buildId:'a'.repeat(40)}));
    writeFileSync(join(root, 'dist/module.js'), 'api module');
    for (const [component, relative] of [['frontend', '.next/server/chunk.js'], ['api', 'dist/module.js']]) {
      const manifest = collectWebImageIdentity(component, 'a'.repeat(40), root);
      assert.match(manifest.compiledTreeSha256, /^[a-f0-9]{64}$/);
      assert.ok(manifest.fileCount >= 3);
      const target = join(root, relative);
      const original = readFileSync(target);
      writeFileSync(target, 'different bytes');
      assert.equal(verifyWebImageIdentity(component, 'a'.repeat(40), root, manifest), false);
      writeFileSync(target, original);
      assert.equal(verifyWebImageIdentity(component, 'a'.repeat(40), root, manifest), true);
      renameSync(target, target + '.renamed');
      assert.equal(verifyWebImageIdentity(component, 'a'.repeat(40), root, manifest), false);
      renameSync(target + '.renamed', target);
      writeFileSync(target + '.extra', original);
      assert.equal(verifyWebImageIdentity(component, 'a'.repeat(40), root, manifest), false);
      rmSync(target + '.extra');
      rmSync(target);
      assert.equal(verifyWebImageIdentity(component, 'a'.repeat(40), root, manifest), false);
      symlinkSync(join(root, 'server.js'), target);
      assert.equal(verifyWebImageIdentity(component, 'a'.repeat(40), root, manifest), false);
      rmSync(target);
      writeFileSync(target, original);
      assert.deepEqual(collectWebImageIdentity(component, 'a'.repeat(40), root), manifest);
      const { compiledTreeSha256, ...oldManifest } = manifest;
      assert.equal(verifyWebImageIdentity(component, 'a'.repeat(40), root, oldManifest), false);
    }
    const frontend = collectCompiledTree('frontend', root);
    mkdirSync(join(root, '.next/cache'));
    writeFileSync(join(root, '.next/cache/ignored'), 'runtime cache');
    assert.deepEqual(collectCompiledTree('frontend', root), frontend);
    writeFileSync(join(root, '.next/static/chunk.js'), 'changed static');
    assert.notEqual(collectCompiledTree('frontend', root).compiledTreeSha256, frontend.compiledTreeSha256);
    rmSync(join(root, '.next/static'), {recursive:true});
    assert.throws(() => collectCompiledTree('frontend', root));
  } finally { rmSync(root, {recursive:true, force:true}); }
});

test('ordinary compiled filenames pass while control characters and replacement code points fail', () => {
  const root = mkdtempSync(join(tmpdir(), 'compiled-tree-names-ci-'));
  try {
    makeFrontendTree(root);
    writeFileSync(join(root, 'server.js'), 'entry');
    const directory = join(root, '.next/server');
    for (const name of ['server-reference-manifest.js', 'chunk-0123456789abcdef.js', 'page_x7f.js', 'español.js', '[id].js']) {
      writeFileSync(join(directory, name), 'fixture');
    }
    const baseline = collectCompiledTree('frontend', root);
    assert.ok(baseline.fileCount >= 9);
    for (const code of [1, 10, 31, 127, 0xfffd]) {
      const path = join(directory, 'bad' + String.fromCodePoint(code) + '.js');
      writeFileSync(path, 'fixture');
      assert.throws(() => collectCompiledTree('frontend', root), /INVALID_TREE_NAME/);
      rmSync(path);
      assert.deepEqual(collectCompiledTree('frontend', root), baseline);
    }
  } finally { rmSync(root, {recursive:true, force:true}); }
});
