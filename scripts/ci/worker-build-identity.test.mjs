import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

test('offline worker identity checks bundled metadata and rejects damaged evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-identity-ci-'));
  try {
    const script = join(dir, 'worker-build-identity.mjs');
    const bundle = join(dir, 'roleplay-audio-worker.mjs');
    const manifest = join(dir, 'build-revision.json');
    copyFileSync(new URL('./worker-build-identity.mjs', import.meta.url), script);
    const payload = 'throw new Error("must never execute worker");';
    writeFileSync(bundle, payload);
    const buildId = 'a'.repeat(40);
    const bundleSha256 = createHash('sha256').update(payload).digest('hex');
    const run = () => {
      const r = spawnSync(process.execPath, [script], {
        cwd: tmpdir(), encoding: 'utf8', timeout: 5000,
        env: { GIT_SHA: 'b'.repeat(40), DATABASE_URL: '', NEXT_PUBLIC_SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '' },
      });
      assert.equal(r.error, undefined);
      assert.equal(r.stderr, '');
      return { code: r.status, value: JSON.parse(r.stdout) };
    };
    const blocked = { code: 1, value: { component: 'worker', status: 'UNVERIFIED', buildId: null, bundleSha256: null } };
    assert.deepEqual(run(), blocked);
    writeFileSync(manifest, JSON.stringify({ buildId, bundleSha256 }));
    assert.deepEqual(run(), { code: 0, value: { component: 'worker', status: 'VERIFIED_LOCAL', buildId, bundleSha256 } });
    for (const badId of [null, '', 'a'.repeat(40) + '\n', 'not-a-revision']) {
      writeFileSync(manifest, JSON.stringify({ buildId: badId, bundleSha256 }));
      assert.deepEqual(run(), blocked);
    }
    writeFileSync(manifest, 'private synthetic invalid JSON');
    assert.deepEqual(run(), blocked);
    writeFileSync(manifest, JSON.stringify({ buildId, bundleSha256 }));
    writeFileSync(bundle, payload + '\n');
    assert.deepEqual(run(), blocked);
    rmSync(bundle);
    assert.deepEqual(run(), blocked);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
