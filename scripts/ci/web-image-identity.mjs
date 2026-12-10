// Offline verification of the selected component's entry file, not all dependencies.
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const entries = Object.freeze({ frontend: 'server.js', api: 'dist/server.js' });
const sha = value => typeof value === 'string' && value.length === 40 && !/[^a-fA-F0-9]/.test(value)
  ? value.toLowerCase() : null;

export function collectWebImageIdentity(component, revision, appRoot) {
  if (!Object.hasOwn(entries, component)) throw new Error('INVALID_COMPONENT');
  const buildId = sha(revision);
  if (component === 'api') {
    const compiled = JSON.parse(readFileSync(join(appRoot, 'dist/build-revision.json'), 'utf8'));
    if (compiled?.buildId !== buildId) throw new Error('API_BUILD_REVISION_MISMATCH');
  }
  const entrySha256 = createHash('sha256').update(readFileSync(join(appRoot, entries[component]))).digest('hex');
  return { component, buildId, entrySha256 };
}

export function verifyWebImageIdentity(component, revision, appRoot, manifest) {
  try {
    const actual = collectWebImageIdentity(component, revision, appRoot);
    return actual.buildId !== null && manifest?.component === actual.component &&
      manifest.buildId === actual.buildId && manifest.entrySha256 === actual.entrySha256;
  } catch {
    return false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, component] = process.argv.slice(2);
    if (process.argv.length !== 4) throw new Error('INVALID_ARGUMENTS');
    const manifestPath = '/opt/interpreters-build-revision.json';
    if (mode === 'write') {
      const manifest = collectWebImageIdentity(component, process.env.GIT_SHA, '/app');
      writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o444, flag: 'wx' });
    } else if (mode === 'verify') {
      if (process.getuid() === 0) throw new Error('ROOT_RUNTIME');
      for (const path of ['/opt', manifestPath, '/opt/interpreters-image-identity.mjs']) {
        const stat = statSync(path);
        if (stat.uid !== 0 || (stat.mode & 0o022) !== 0) throw new Error('WRITABLE_METADATA');
      }
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (!verifyWebImageIdentity(component, process.env.EXPECTED_BUILD_SHA, '/app', manifest))
        throw new Error('UNVERIFIED');
      console.log('Offline component identity confirmed.');
    } else throw new Error('INVALID_MODE');
  } catch {
    console.error('Offline component identity not confirmed.');
    process.exitCode = 78;
  }
}
