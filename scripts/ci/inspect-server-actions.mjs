import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ACTION_ID = /^[a-f0-9]{40,64}$/i;

export function inspectManifest(manifest, actionId) {
  if (!ACTION_ID.test(actionId ?? '')) throw new Error('invalid_action_id');
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('invalid_manifest');
  const groups = {};
  const fingerprintInput = [];
  for (const runtime of ['node', 'edge']) {
    const group = manifest[runtime];
    if (!group || typeof group !== 'object' || Array.isArray(group)) throw new Error('invalid_manifest_group');
    const ids = Object.keys(group);
    if (!ids.every(id => ACTION_ID.test(id))) throw new Error('unexpected_action_id_format');
    ids.sort();
    fingerprintInput.push([runtime, ids]);
    groups[runtime] = { count: ids.length, requestedActionPresent: Object.hasOwn(group, actionId) };
  }
  return {
    schema: 1,
    requestedActionPresent: groups.node.requestedActionPresent || groups.edge.requestedActionPresent,
    node: groups.node,
    edge: groups.edge,
    actionIdSetFingerprint: createHash('sha256').update(JSON.stringify(fingerprintInput)).digest('hex'),
    encryptionKeyPresent: typeof manifest.encryptionKey === 'string' && manifest.encryptionKey.length > 0,
  };
}

function readManifest(root) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(resolve(root, '.next/server/server-reference-manifest.json'), 'utf8')); }
  catch { throw new Error('manifest_unavailable_or_invalid_json'); }
  return manifest;
}

export function inspectBuild(root, actionId) {
  return inspectManifest(readManifest(root), actionId);
}

// Compare the builder and packaged artifact, not independently rebuilt images.
// Never print action IDs, worker mappings, key values or key fingerprints.
export function verifyPackagedBuild(root, packagedRoot) {
  const original = readManifest(root);
  const packaged = readManifest(packagedRoot);
  const placeholder = '0'.repeat(42);
  const a = inspectManifest(original, placeholder);
  const b = inspectManifest(packaged, placeholder);
  if (!a.encryptionKeyPresent || !b.encryptionKeyPresent) throw new Error('missing_encryption_key');
  if (original.encryptionKey !== packaged.encryptionKey) throw new Error('packaged_encryption_key_mismatch');
  if (a.actionIdSetFingerprint !== b.actionIdSetFingerprint) throw new Error('packaged_action_set_mismatch');
  return { schema: 1, packagedActionSetMatches: true, packagedEncryptionKeyMatches: true, nodeCount: b.node.count, edgeCount: b.edge.count };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args[0] === '--verify-package') {
      if (args.length !== 3) throw new Error('invalid_arguments');
      console.log(JSON.stringify(verifyPackagedBuild(args[1], args[2]), null, 2));
    } else {
      if (args.length < 1 || args.length > 2) throw new Error('invalid_arguments');
      console.log(JSON.stringify(inspectBuild(args[1] ?? process.cwd(), args[0]), null, 2));
    }
  } catch (error) {
    // Never log raw parser or filesystem errors, manifest entries, or secrets.
    const allowed = ['invalid_action_id', 'invalid_manifest', 'invalid_manifest_group', 'unexpected_action_id_format', 'manifest_unavailable_or_invalid_json', 'invalid_arguments', 'missing_encryption_key', 'packaged_encryption_key_mismatch', 'packaged_action_set_mismatch'];
    console.error(JSON.stringify({ error: allowed.includes(error?.message) ? error.message : 'inspection_failed' }));
    process.exitCode = 1;
  }
}
