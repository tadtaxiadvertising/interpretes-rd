// Offline verification of selected compiled trees, not all image dependencies.
import { readFileSync, writeFileSync, statSync, lstatSync, readdirSync, openSync, readSync, closeSync, fstatSync, constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const entries = Object.freeze({ frontend: 'server.js', api: 'dist/server.js' });
const sha = value => typeof value === 'string' && value.length === 40 && !/[^a-fA-F0-9]/.test(value)
  ? value.toLowerCase() : null;

// Scope deliberately excludes node_modules, writable Next cache and runtime
// secrets. A deterministic, length-framed stream binds names, types and bytes.
const compiledRoots = Object.freeze({
  frontend: ['server.js', '.next/BUILD_ID', '.next/server', '.next/static'],
  api: ['dist'],
});
const limits = Object.freeze({ nodes: 100000, depth: 64, fileBytes: 128 * 1024 * 1024, totalBytes: 2 * 1024 * 1024 * 1024 });
const sameStat = (a, b) => a.dev === b.dev && a.ino === b.ino &&
  a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

export function collectCompiledTree(component, appRoot) {
  if (!Object.hasOwn(compiledRoots, component)) throw new Error('INVALID_COMPONENT');
  if (!lstatSync(appRoot).isDirectory() ||
      (component === 'frontend' && !lstatSync(join(appRoot, '.next')).isDirectory()))
    throw new Error('INVALID_TREE_ROOT');
  const tree = createHash('sha256');
  const buffer = Buffer.alloc(64 * 1024);
  let nodes = 0;
  let fileCount = 0;
  let totalBytes = 0;
  let entrySha256 = null;
  const record = value => {
    const bytes = Buffer.from(JSON.stringify(value), 'utf8');
    tree.update(String(bytes.length) + ':').update(bytes);
  };
  function visit(relative, depth) {
    if (++nodes > limits.nodes || depth > limits.depth || Buffer.byteLength(relative) > 4096)
      throw new Error('TREE_LIMIT');
    const path = join(appRoot, relative);
    const before = lstatSync(path);
    if (before.isDirectory()) {
      record(['directory', relative]);
      const names = readdirSync(path).sort();
      if (names.length > limits.nodes - nodes) throw new Error('TREE_LIMIT');
      for (const name of names) {
        if (!name || name === '.' || name === '..' || Array.from(name).some(character => {
          const code = character.codePointAt(0);
          return code < 32 || code === 127 || code === 0xfffd;
        }))
          throw new Error('INVALID_TREE_NAME');
        visit(relative + '/' + name, depth + 1);
      }
      if (!sameStat(before, lstatSync(path))) throw new Error('TREE_CHANGED');
      return;
    }
    if (!before.isFile() || before.size > limits.fileBytes ||
        totalBytes + before.size > limits.totalBytes) throw new Error('INVALID_TREE_FILE');
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || !sameStat(before, opened)) throw new Error('TREE_CHANGED');
      const hash = createHash('sha256');
      let count = 0;
      for (;;) {
        const n = readSync(fd, buffer, 0, buffer.length, null);
        if (!n) break;
        count += n;
        if (count > before.size) throw new Error('TREE_CHANGED');
        hash.update(buffer.subarray(0, n));
      }
      if (count !== before.size || !sameStat(before, fstatSync(fd)) ||
          !sameStat(before, lstatSync(path))) throw new Error('TREE_CHANGED');
      const fileHash = hash.digest('hex');
      if (relative === entries[component]) entrySha256 = fileHash;
      record(['file', relative, count, fileHash]);
      totalBytes += count;
      fileCount++;
    } finally { closeSync(fd); }
  }
  record(['compiled-tree-v1', component]);
  for (const relative of compiledRoots[component]) {
    const stat = lstatSync(join(appRoot, relative));
    const directory = relative === 'dist' || relative === '.next/server' || relative === '.next/static';
    if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error('INVALID_TREE_ROOT');
    visit(relative, 0);
  }
  if (!entrySha256 || !fileCount) throw new Error('EMPTY_TREE');
  return { entrySha256, compiledTreeSha256: tree.digest('hex'), fileCount, totalBytes };
}

export function collectWebImageIdentity(component, revision, appRoot) {
  if (!Object.hasOwn(entries, component)) throw new Error('INVALID_COMPONENT');
  const buildId = sha(revision);
  if (component === 'api') {
    const metadataPath = join(appRoot, 'dist/build-revision.json');
    if (!lstatSync(join(appRoot, 'dist')).isDirectory()) throw new Error('INVALID_TREE_ROOT');
    const metadataStat = lstatSync(metadataPath);
    if (!metadataStat.isFile() || metadataStat.size > 4096) throw new Error('INVALID_API_METADATA');
    const compiled = JSON.parse(readFileSync(metadataPath, 'utf8'));
    if (compiled?.buildId !== buildId) throw new Error('API_BUILD_REVISION_MISMATCH');
  }
  return { component, buildId, ...collectCompiledTree(component, appRoot) };
}

export function verifyWebImageIdentity(component, revision, appRoot, manifest) {
  try {
    const actual = collectWebImageIdentity(component, revision, appRoot);
    return actual.buildId !== null && manifest?.component === actual.component &&
      manifest.buildId === actual.buildId && manifest.entrySha256 === actual.entrySha256 &&
      manifest.compiledTreeSha256 === actual.compiledTreeSha256 &&
      manifest.fileCount === actual.fileCount && manifest.totalBytes === actual.totalBytes;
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
