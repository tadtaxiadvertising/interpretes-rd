import 'server-only';

type Manifest = Readonly<{
  scopeId: string; snapshotId: string; expectedCount: number; observedAtMs: number;
}>;
type Entry = Readonly<{ kind: 'folder'; name: string }> | Readonly<{
  kind: 'object'; name: string; sizeBytes: number; version: string; updatedAtMs: number;
}>;
type ListRequest = Readonly<{
  scopeId: string; snapshotId: string; bucket: 'roleplay-audio';
  prefix: string; after: string | null; limit: number;
}>;
type ListPage = Readonly<Omit<ListRequest, 'limit'> & {
  entries: readonly Entry[]; nextCursor: string | null;
}>;
type ListPort = (request: ListRequest, signal: AbortSignal) => Promise<ListPage>;
type ObjectEvidence = Readonly<{
  path: string; sizeBytes: number; version: string; updatedAtMs: number;
}>;
type ObjectPage = Readonly<{
  scopeId: string; snapshotId: string; after: string | null;
  nextCursor: string | null; rows: readonly ObjectEvidence[];
}>;

const validId = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 64 && !/[^a-f0-9]/.test(v);
const segment = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 255 &&
  !/[^A-Za-z0-9_.-]/.test(v) && v !== '.' && v !== '..';
const time = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const unresolved = () => Object.freeze({
  status: 'UNRESOLVED' as const, inventoryComplete: false as const,
  deletionAuthorized: false as const, mutationAuthorized: false as const,
});

/**
 * Staged normalized read-only port, not a Supabase SDK adapter. A trusted
 * caller must independently establish scope, count and observation identity.
 * No network transport or production entrypoint. Returned keys and versions
 * are private evidence; do not serialize to shared logs or client responses.
 * Even a coherent traversal cannot attest global coverage or stable Storage.
 */
export async function collectAudioStorageTree(
  supplied: Manifest, list: ListPort, signal: AbortSignal, pageSize = 1000,
) {
  try {
    if (!supplied || !validId(supplied.scopeId) || !validId(supplied.snapshotId) ||
        !time(supplied.observedAtMs) || !Number.isSafeInteger(supplied.expectedCount) ||
        supplied.expectedCount < 0 || supplied.expectedCount > 100000 ||
        !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000 ||
        typeof list !== 'function' || !signal || signal.aborted) return unresolved();
    const manifest = Object.freeze({ scopeId: supplied.scopeId, snapshotId: supplied.snapshotId,
      expectedCount: supplied.expectedCount, observedAtMs: supplied.observedAtMs });
    const pending: { prefix: string; depth: number }[] = [{ prefix: '', depth: 0 }];
    const objects: ObjectEvidence[] = [];
    const seenPaths = new Set<string>();
    let calls = 0;
    for (let index = 0; index < pending.length; index++) {
      const { prefix, depth } = pending[index];
      let cursor: string | null = null;
      let first = true;
      do {
        if (signal.aborted || ++calls > 100) return unresolved();
        const request: ListRequest = Object.freeze({
          scopeId: manifest.scopeId, snapshotId: manifest.snapshotId,
          bucket: 'roleplay-audio', prefix, after: cursor, limit: pageSize,
        });
        const page: ListPage = await list(request, signal);
        if (signal.aborted || !page || page.scopeId !== request.scopeId ||
            page.snapshotId !== request.snapshotId || page.bucket !== request.bucket ||
            page.prefix !== prefix || page.after !== cursor ||
            !Array.isArray(page.entries) || page.entries.length > pageSize ||
            (page.entries.length === 0 && (!first || page.nextCursor !== null))) return unresolved();

        for (const entry of page.entries) {
          if (!entry || !segment(entry.name) ||
              (cursor !== null && entry.name <= cursor)) return unresolved();
          cursor = entry.name;
          const path: string = prefix ? prefix + '/' + entry.name : entry.name;
          if (path.length > 512 || seenPaths.has(path)) return unresolved();
          seenPaths.add(path);
          if (entry.kind === 'folder') {
            if (depth >= 16 || pending.length >= 100) return unresolved();
            pending.push({ prefix: path, depth: depth + 1 });
          } else if (entry.kind === 'object') {
            if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes <= 0 ||
                typeof entry.version !== 'string' || entry.version.length < 1 ||
                entry.version.length > 256 || /[\x00-\x20\x7f]/.test(entry.version) ||
                !time(entry.updatedAtMs) || entry.updatedAtMs > manifest.observedAtMs ||
                objects.length >= manifest.expectedCount) return unresolved();
            objects.push(Object.freeze({ path, sizeBytes: entry.sizeBytes,
              version: entry.version, updatedAtMs: entry.updatedAtMs }));
          } else return unresolved();
        }
        if (page.nextCursor !== null && page.nextCursor !== cursor) return unresolved();
        if (page.nextCursor === null) break;
        first = false;
      } while (true);
    }
    if (signal.aborted || objects.length !== manifest.expectedCount) return unresolved();
    objects.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    const objectPages: ObjectPage[] = [];
    // Repartition globally sorted keys for the existing inventory verifier.
    for (let i = 0; i < Math.max(1, objects.length); i += 1000) {
      const rows = Object.freeze(objects.slice(i, i + 1000));
      objectPages.push(Object.freeze({ scopeId: manifest.scopeId, snapshotId: manifest.snapshotId,
        after: i === 0 ? null : objects[i - 1].path,
        nextCursor: i + 1000 >= objects.length ? null : rows[rows.length - 1].path, rows }));
    }
    return Object.freeze({ status: 'COLLECTED' as const,
      objects: manifest, objectPages: Object.freeze(objectPages), inventoryComplete: false as const,
      deletionAuthorized: false as const, mutationAuthorized: false as const });
  } catch {
    return unresolved();
  }
}
