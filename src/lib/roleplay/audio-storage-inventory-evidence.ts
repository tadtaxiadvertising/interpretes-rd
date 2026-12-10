import 'server-only';

type Manifest = Readonly<{ scopeId: string; snapshotId: string; expectedCount: number }>;
type Page<T> = Readonly<{
  scopeId: string; snapshotId: string; after: string | null;
  nextCursor: string | null; rows: readonly T[];
}>;
type ObjectRow = Readonly<{ path: string }>;
type ReferenceRow = Readonly<{ rowKey: string; kind: 'path' | 'url'; value: string }>;
type InventoryInput = Readonly<{
  projectOrigin: string;
  candidatePath: string;
  sourcePath: string;
  publishedPath: string;
  objects: Manifest;
  references: Manifest;
  objectPages: readonly Page<ObjectRow>[];
  referencePages: readonly Page<ReferenceRow>[];
}>;

const limitPages = 100;
const limitRows = 1000;
const validKey = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 512 &&
  v.split('/').every(part => part.length > 0 && !/[^A-Za-z0-9_.-]/.test(part) && part !== '.' && part !== '..');
const validId = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 64 && !/[^a-f0-9]/.test(v);
const validManifest = (m: Manifest): boolean =>
  !!m && validId(m.scopeId) && validId(m.snapshotId) &&
  Number.isSafeInteger(m.expectedCount) && m.expectedCount >= 0 &&
  m.expectedCount <= limitPages * limitRows;

function validatePages<T>(
  manifest: Manifest,
  pages: readonly Page<T>[],
  getKey: (row: T) => string,
  visit: (row: T) => boolean,
): boolean {
  if (!validManifest(manifest) || !Array.isArray(pages) ||
      pages.length < 1 || pages.length > limitPages) return false;
  let cursor: string | null = null;
  let count = 0;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const last = i === pages.length - 1;
    if (!page || page.scopeId !== manifest.scopeId || page.snapshotId !== manifest.snapshotId ||
        page.after !== cursor || !Array.isArray(page.rows) || page.rows.length > limitRows ||
        (page.rows.length === 0 && !(i === 0 && last && manifest.expectedCount === 0))) return false;
    for (const row of page.rows) {
      const key = getKey(row);
      // The adapter must provide ASCII lexical key order, not locale ordering.
      if (!validKey(key) || (cursor !== null && key <= cursor) || !visit(row)) return false;
      cursor = key;
      if (++count > manifest.expectedCount) return false;
    }
    if (last ? page.nextCursor !== null : page.nextCursor !== cursor) return false;
  }
  return count === manifest.expectedCount;
}

/**
 * Only resolve exact, canonical legacy-bucket identities. Signed URL tokens
 * are neither retained nor returned; query data never determines the key.
 * Encoded/ambiguous paths, other origins/buckets and unknown formats remain
 * unresolved, not evidence of absence. No URL is fetched.
 */
function resolveReference(row: ReferenceRow, origin: string): string | null {
  if (!row || typeof row.value !== 'string' || row.value.length > 8192) return null;
  if (row.kind === 'path') return validKey(row.value) ? row.value : null;
  if (row.kind !== 'url' || /[\x00-\x20\x7f\\#]/.test(row.value)) return null;
  const url = new URL(row.value);
  if (url.origin !== origin || url.username || url.password || url.hash) return null;
  const rawPath = row.value.split('?')[0];
  for (const mode of ['public', 'authenticated', 'sign']) {
    const prefix = origin + '/storage/v1/object/' + mode + '/roleplay-audio/';
    if (!rawPath.startsWith(prefix)) continue;
    const path = rawPath.slice(prefix.length);
    if (!validKey(path) || rawPath !== origin + url.pathname) return null;
    if (mode === 'sign') {
      const tokens = url.searchParams.getAll('token');
      if (tokens.length !== 1 || !tokens[0] ||
          [...url.searchParams.keys()].some(name => name !== 'token')) return null;
    } else if (row.value !== rawPath) return null;
    return path;
  }
  return null;
}

const unresolved = () => Object.freeze({
  status: 'UNRESOLVED' as const, deletionAuthorized: false as const, mutationAuthorized: false as const,
});

/**
 * Validate supplied, independently counted pages; no production collector.
 * CONSISTENT describes only the supplied batches, not a proof that the
 * manifests are authoritative, snapshots stable, or all consumers covered.
 * Never use this result alone to set inventoryComplete/referenceCoverageComplete.
 * No network, credentials, raw identifiers, object keys or tokens in results.
 */
export function inspectAudioStorageInventory(input: InventoryInput) {
  try {
    if (!input || typeof input.projectOrigin !== 'string' || input.projectOrigin.length > 256) return unresolved();
    const origin = new URL(input.projectOrigin);
    if (origin.protocol !== 'https:' || input.projectOrigin !== origin.origin ||
        !validKey(input.candidatePath) || !validKey(input.sourcePath) || !validKey(input.publishedPath) ||
        new Set([input.candidatePath, input.sourcePath, input.publishedPath]).size !== 3 ||
        !validManifest(input.objects) || !validManifest(input.references) ||
        input.objects.scopeId !== input.references.scopeId) return unresolved();

    let candidatePresent = false;
    let sourcePresent = false;
    let publishedPresent = false;
    let referenceCount = 0;
    if (!validatePages(input.objects, input.objectPages, row => row.path, row => {
      if (row.path === input.candidatePath) candidatePresent = true;
      if (row.path === input.sourcePath) sourcePresent = true;
      if (row.path === input.publishedPath) publishedPresent = true;
      return true;
    })) return unresolved();

    if (!validatePages(input.references, input.referencePages, row => row.rowKey, row => {
      const path = resolveReference(row, origin.origin);
      if (path === null) return false;
      if (path === input.candidatePath) referenceCount++;
      return true;
    })) return unresolved();

    return Object.freeze({
      status: 'CONSISTENT' as const,
      objectCount: input.objects.expectedCount, referenceRows: input.references.expectedCount,
      candidatePresent, sourcePresent, publishedPresent, referenceCount,
      deletionAuthorized: false as const, mutationAuthorized: false as const,
    });
  } catch {
    return unresolved();
  }
}
