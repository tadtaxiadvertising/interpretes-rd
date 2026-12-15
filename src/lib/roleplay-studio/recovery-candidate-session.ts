import { STUDIO_RECOVERY_CANDIDATE_KEY, STUDIO_RECOVERY_CANDIDATE_LOCK } from './recovery-migration-candidate';
import { commitRecoverySlot } from './recovery-storage';
import { acquireRecoverySlotLease } from './recovery-storage-exclusive';
import { createRecoveryLeaseSession } from './recovery-lease-session';

/** Experimental fixed-slot adapter. No fallback to the conventional key.
 * All candidate mutations, including explicit import, share one lock. */
export function readRecoveryCandidate(): string | null {
  return localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY);
}
export function createRecoveryCandidateSession(
  locks: LockManager | null = typeof navigator !== 'undefined' ? navigator.locks ?? null : null,
) {
  return createRecoveryLeaseSession(signal => acquireRecoverySlotLease(
    STUDIO_RECOVERY_CANDIDATE_LOCK,
    (expected, replacement) => commitRecoverySlot(STUDIO_RECOVERY_CANDIDATE_KEY, expected, replacement),
    locks, signal,
  ));
}
