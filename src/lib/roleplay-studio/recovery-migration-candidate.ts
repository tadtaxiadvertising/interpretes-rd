import { STUDIO_RECOVERY_KEY, createStudioRecovery, openStudioRecovery } from './recovery';

// Storage protocol candidate only, not a new JSON format. Older builds only
// know the v1 slot and cannot overwrite this independently named slot.
export const STUDIO_RECOVERY_CANDIDATE_KEY = 'interpretes-rd:audio-studio:recovery:isolated-v2';
export const STUDIO_RECOVERY_CANDIDATE_LOCK = STUDIO_RECOVERY_CANDIDATE_KEY + ':exclusive';

export type SourceIdentity = { size: number; fingerprint: string; duration: number };
type MigrationResult =
  | { status: 'copied' }
  | { status: 'occupied' | 'legacy-changed' | 'invalid' | 'busy' | 'unsupported' | 'cancelled' };
type StorageAccess = Pick<Storage, 'getItem' | 'setItem'>;

/** Rebuild portable recovery data from validated fields only. */
export function normalizeRecoveryCandidate(raw: string, source: SourceIdentity): string {
  const restored = openStudioRecovery(raw, source.size, source.fingerprint, source.duration);
  // Rebuild from allowlisted validated fields; never duplicate unknown
  // properties from a legacy envelope into a second storage namespace.
  const turns = restored.segments.map((turn, index) => ({ ...turn, id: String(index) }));
  const confirmed = new Set([...restored.confirmed].map(String));
  return createStudioRecovery(source.size, source.fingerprint, source.duration,
    turns, confirmed, turns[restored.active]?.id, restored.playhead,
    restored.excluded, restored.production, restored.editorialTopic ?? undefined);
}

/**
 * Explicit import prototype. The caller must obtain consent for the exact
 * reviewed legacy bytes and supply the identity of the reselected recording.
 * No automatic fallback, deletion, overwrite, or synchronization with v1.
 * The editor supplies a live consent/context check for the lock callback.
 */
export async function importLegacyRecoveryCandidate(
  reviewedLegacy: string,
  source: SourceIdentity,
  locks: LockManager | null = typeof navigator !== 'undefined' ? navigator.locks ?? null : null,
  storage: StorageAccess = localStorage,
  stillCurrent: () => boolean = () => true,
): Promise<MigrationResult> {
  if (!locks) return { status: 'unsupported' };
  let candidate: string;
  try {
    candidate = normalizeRecoveryCandidate(reviewedLegacy, source);
  } catch {
    return { status: 'invalid' };
  }
  return locks.request(STUDIO_RECOVERY_CANDIDATE_LOCK, { mode: 'exclusive', ifAvailable: true }, (lock): MigrationResult => {
    if (!lock) return { status: 'busy' };
    if (!stillCurrent()) return { status: 'cancelled' };
    if (storage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY) !== null) return { status: 'occupied' };
    if (storage.getItem(STUDIO_RECOVERY_KEY) !== reviewedLegacy) return { status: 'legacy-changed' };
    // This imports a reviewed immutable copy, not the "latest" v1 state.
    // v1 is never removed or rewritten, including when quota writes fail.
    storage.setItem(STUDIO_RECOVERY_CANDIDATE_KEY, candidate);
    return { status: 'copied' };
  });
}
