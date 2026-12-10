// Standalone offline image probe. No worker, Prisma, Storage or env imports.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const invalid = () => {
  console.log(JSON.stringify({ component: 'worker', status: 'UNVERIFIED', buildId: null, bundleSha256: null }));
  process.exitCode = 1;
};

try {
  const manifest = JSON.parse(readFileSync(new URL('./build-revision.json', import.meta.url), 'utf8'));
  const bundleSha256 = createHash('sha256')
    .update(readFileSync(new URL('./roleplay-audio-worker.mjs', import.meta.url))).digest('hex');
  if (!manifest || typeof manifest.buildId !== 'string' ||
      manifest.buildId.length !== 40 || /[^a-f0-9]/.test(manifest.buildId) ||
      manifest.bundleSha256 !== bundleSha256) {
    invalid();
  } else {
    console.log(JSON.stringify({ component: 'worker', status: 'VERIFIED_LOCAL', buildId: manifest.buildId, bundleSha256 }));
  }
} catch {
  // Never expose file contents, paths, credentials or provider errors.
  invalid();
}
