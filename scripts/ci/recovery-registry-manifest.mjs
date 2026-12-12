// Explicit operator-side manifest lookup; no login, pull, build, run or push.
import { spawnSync } from 'node:child_process';
import { openSync, fstatSync, readSync, closeSync, constants } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { inspectRecoveryReceipt } from './recovery-receipt-evidence.mjs';

const result = status => Object.freeze({
  status, manifestLookupVerified:status === 'MANIFEST_VISIBLE_REVIEW_ONLY',
  layersVerified:false, provenanceVerified:false,
  deploymentAuthorized:false, rollbackAuthorized:false,
});

export function inspectRecoveryRegistry(receipt, expected, run = spawnSync) {
  try {
    if (inspectRecoveryReceipt(receipt, expected).status !== 'REVIEW_ONLY')
      return result('UNRESOLVED');
    // Scope to the actual repository. Never pass a supplied URL or mutable tag.
    if (expected.repository !== 'tadtaxiadvertising/interpretes-rd') return result('UNRESOLVED');
    const reference = 'ghcr.io/' + expected.repository + '-' + expected.component + '@' + expected.digest;
    const response = run('docker', [
      'buildx','imagetools','inspect','--format','{{.Manifest.Digest}}',reference,
    ], {encoding:'utf8',timeout:15000,maxBuffer:16384,shell:false,stdio:['ignore','pipe','pipe']});
    if (!response || response.error || response.signal || response.status !== 0 ||
        typeof response.stdout !== 'string') return result('UNRESOLVED');
    // Permit exactly the expected digest, optionally followed by one newline.
    const output = response.stdout;
    if (![expected.digest, expected.digest + String.fromCharCode(10),
          expected.digest + String.fromCharCode(13,10)].includes(output)) return result('UNRESOLVED');
    return result('MANIFEST_VISIBLE_REVIEW_ONLY');
  } catch {
    return result('UNRESOLVED');
  }
}

// JSON.parse validates syntax first, but silently accepts duplicate object keys.
// Scan the original JSON tokens (including escaped keys) before trusting it.
function parseUnambiguousEvidence(source) {
  const parsed = JSON.parse(source);
  const frames = [];
  const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\]]/gs;
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    if (token === '{') frames.push(new Set());
    else if (token === '[') frames.push(null);
    else if (token === '}' || token === ']') frames.pop();
    else if (frames.at(-1) instanceof Set &&
        /^[ \t\r\n]*:/.test(source.slice(match.index + token.length))) {
      const key = JSON.parse(token);
      const keys = frames.at(-1);
      if (keys.has(key)) throw new Error('INVALID_EVIDENCE');
      keys.add(key);
    }
  }
  return parsed;
}

// Bounded local JSON input. No paths or parsed fields are emitted.
export function readEvidence(path) {
  const fd = openSync(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > 16384) throw new Error('INVALID_EVIDENCE');
    const bytes = Buffer.alloc(16385);
    let count = 0;
    while (count < bytes.length) {
      const n = readSync(fd,bytes,count,bytes.length-count,null);
      if (!n) break;
      count += n;
    }
    if (count !== stat.size || count > 16384) throw new Error('INVALID_EVIDENCE');
    return parseUnambiguousEvidence(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,count)));
  } finally { closeSync(fd); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let evidence = result('UNRESOLVED');
  try {
    // No implicit execution in CI, and no arbitrary registry credentials.
    if (process.argv.length === 5 && process.argv[2] === '--inspect-registry-read-only' &&
        process.env.GITHUB_ACTIONS !== 'true') {
      evidence = inspectRecoveryRegistry(readEvidence(process.argv[3]),readEvidence(process.argv[4]));
    }
  } catch { /* fixed diagnostic */ }
  console.log(JSON.stringify(evidence));
  if (!evidence.manifestLookupVerified) process.exitCode = 78;
}
