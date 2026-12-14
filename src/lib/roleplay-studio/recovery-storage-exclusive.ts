import { commitRecoverySnapshot, type RecoveryMutationResult } from './recovery-storage';
import { STUDIO_RECOVERY_KEY } from './recovery';

export const STUDIO_RECOVERY_LOCK = STUDIO_RECOVERY_KEY + ':exclusive';
export type ExclusiveRecoveryResult = RecoveryMutationResult | { status: 'busy' | 'unsupported' };

/**
 * Candidate for a coordinated recovery writer. All competing writers must
 * participate in this lock protocol; the existing synchronous writer does not.
 * Do not use in editor/publication until their entire lifecycle is migrated.
 * No queue, implicit retry, lock stealing, or unprotected fallback.
 */
export async function commitRecoverySnapshotExclusive(
  expected: string | null,
  replacement: string | null,
  locks: LockManager | null = typeof navigator !== 'undefined' ? navigator.locks ?? null : null,
): Promise<ExclusiveRecoveryResult> {
  if (!locks) return { status: 'unsupported' };
  return locks.request(STUDIO_RECOVERY_LOCK, { mode: 'exclusive', ifAvailable: true }, (lock): ExclusiveRecoveryResult => {
    if (!lock) return { status: 'busy' };
    // Read the expected value only after obtaining exclusive ownership.
    return commitRecoverySnapshot(expected, replacement);
  });
}
