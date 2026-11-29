import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

function listFiles(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const path = join(root, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
assert(!Object.keys(lock.packages).some(path => /(?:^|\/)node_modules\/(?:@huggingface\/transformers|onnxruntime-(?:node|web|common))$/.test(path)),
  'Retired Live npm dependencies must not remain in the lockfile');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
assert(!pkg.dependencies?.['@huggingface/transformers'] && !pkg.devDependencies?.['@huggingface/transformers'],
  'Retired Transformers dependency must not remain in package.json');
assert(!Object.values(pkg.scripts ?? {}).some(command => /prepare:live-wasm|prepare-local-ort-assets/.test(command)),
  'Retired WASM preparation must not remain in package scripts');

const paths = JSON.parse(readFileSync('.next/server/app-paths-manifest.json', 'utf8'));
assert(!Object.keys(paths).some(path => path === '/live/page' || path.startsWith('/live/')),
  'Retired Live route must not appear in the app manifest');

const files = listFiles('.next/static/chunks');
assert(!files.some(path => /live-whisper-asr-worker[.\-]/i.test(path)),
  'Retired Live Worker must not appear in the compiled chunks');

const manifest = JSON.parse(readFileSync('.next/routes-manifest.json', 'utf8'));
const rules = manifest.headers ?? [];
assert(!rules.some(rule => /\/live(?:\/|$)|live-whisper/i.test(rule.source)),
  'Retired Live CSP exceptions must not appear in the route manifest');
const policies = rules.flatMap(rule => rule.headers)
  .filter(header => header.key.toLowerCase() === 'content-security-policy');
assert(policies.length > 0, 'Expected the normal site CSP');
assert(!policies.some(header => /huggingface\.co|hf\.co|xethub\.hf\.co/i.test(header.value)),
  'Retired model-download CSP permissions must not remain');

console.log('PASS: Live route, dedicated Worker and model CSP exceptions are absent.');
