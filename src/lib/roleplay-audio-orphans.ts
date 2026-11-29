/**
 * Pure classification of stored MP3 objects against the paths the database
 * actually uses.
 *
 * A candidate may upload `audio/mpeg` directly. In that case the object is
 * stored as `responses/<session>/<scenario>/<uuid>.mp3` in
 * `RoleplayResponse.sourceAudioPath`, the response is marked `READY` and
 * `processedAudioPath` is never populated. `RoleplayAudioJob.sourceAudioPath`
 * also holds in-flight uploads. Any of those objects is in active use and must
 * never be treated as an orphan.
 *
 * Comparison is case-insensitive on purpose: a legacy path stored with a
 * different case must protect the object rather than allow its deletion.
 */
export function findOrphanMp3Paths(
  storedPaths: readonly string[],
  referencedPaths: readonly (string | null | undefined)[],
): string[] {
  const referenced = new Set(
    referencedPaths
      .filter((path): path is string => typeof path === 'string' && path.length > 0)
      .map((path) => path.toLowerCase()),
  );

  return Array.from(
    new Set(
      storedPaths.filter(
        (path) =>
          typeof path === 'string' &&
          path.toLowerCase().endsWith('.mp3') &&
          !referenced.has(path.toLowerCase()),
      ),
    ),
  );
}

/** Explicit value required to authorise an irreversible cleanup run. */
export const DELETE_CONFIRMATION = 'DELETE';
/** Maximum objects removed by a single cleanup run unless explicitly raised. */
export const DEFAULT_MAX_ORPHAN_DELETIONS = 200;

export interface DeletionGuardInput {
  deleteMode: boolean;
  confirmation: string | undefined;
  orphanCount: number;
  maxDeleteRaw: string | undefined;
}

export interface DeletionGuardResult {
  allowed: boolean;
  reason: string;
  limit: number;
}

/**
 * Fails closed for every irreversible run: an explicit confirmation is
 * required, the orphan count must be bounded, and a malformed limit is
 * rejected instead of silently disabling the cap.
 */
export function evaluateDeletionGuard(input: DeletionGuardInput): DeletionGuardResult {
  const rawLimit = input.maxDeleteRaw?.trim();
  const parsedLimit = rawLimit === undefined || rawLimit === ''
    ? DEFAULT_MAX_ORPHAN_DELETIONS
    : Number(rawLimit);
  const limit = Number.isInteger(parsedLimit) && parsedLimit > 0
    ? parsedLimit
    : DEFAULT_MAX_ORPHAN_DELETIONS;
  const reject = (reason: string): DeletionGuardResult => ({ allowed: false, reason, limit });

  if (!input.deleteMode) return reject('dry-run: no --delete flag');
  if (input.confirmation !== DELETE_CONFIRMATION) {
    return reject('explicit confirmation required (ORPHAN_AUDIO_CONFIRM_DELETE=DELETE)');
  }
  if (rawLimit && (!Number.isInteger(parsedLimit) || parsedLimit <= 0)) {
    return reject('ORPHAN_AUDIO_MAX_DELETE must be a positive integer');
  }
  if (!Number.isInteger(input.orphanCount) || input.orphanCount < 0) {
    return reject('invalid orphan count');
  }
  if (input.orphanCount === 0) return reject('no orphaned MP3 objects to delete');
  if (input.orphanCount > limit) {
    return reject(`orphan count ${input.orphanCount} exceeds the ${limit}-object limit; raise ORPHAN_AUDIO_MAX_DELETE explicitly`);
  }

  return {
    allowed: true,
    reason: `deleting ${input.orphanCount} orphaned MP3 object(s) (limit ${limit})`,
    limit,
  };
}

export interface StorageListEntry {
  name: string;
  id?: string | null;
  metadata?: unknown;
}

export interface StorageListPage {
  data: StorageListEntry[] | null;
  error: { message: string } | null;
}

export type StorageLister = (
  prefix: string,
  options: { limit: number; offset: number },
) => Promise<StorageListPage>;

const STORAGE_PAGE_SIZE = 1000;
const MAX_STORAGE_PAGES = 1000;

/**
 * Lists every MP3 below `prefix`, following folders and paginating each level.
 * Supabase Storage caps a single `list` call at 1000 entries, so a single page
 * would silently miss objects in large buckets.
 */
export async function listMp3StoragePaths(
  list: StorageLister,
  prefix = 'responses',
): Promise<string[]> {
  const out: string[] = [];

  for (let page = 0; page < MAX_STORAGE_PAGES; page += 1) {
    const offset = page * STORAGE_PAGE_SIZE;
    const { data, error } = await list(prefix, { limit: STORAGE_PAGE_SIZE, offset });
    if (error) throw new Error(`list ${prefix}@${offset}: ${error.message}`);

    const entries = data ?? [];
    for (const entry of entries) {
      const path = `${prefix}/${entry.name}`;
      if (!entry.metadata || entry.id === null) {
        out.push(...(await listMp3StoragePaths(list, path)));
      } else if (entry.name.toLowerCase().endsWith('.mp3')) {
        out.push(path);
      }
    }

    if (entries.length < STORAGE_PAGE_SIZE) return out;
  }

  throw new Error(`list ${prefix}: exceeded ${MAX_STORAGE_PAGES} pages; refusing to continue`);
}
