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


export type RecoveryLease = {
  commit: (expected: string | null, replacement: string | null) => RecoveryMutationResult | { status: 'released' };
  release: () => Promise<void>;
};
export type RecoveryLeaseResult =
  | { status: 'acquired'; lease: RecoveryLease }
  | { status: 'busy' | 'unsupported' };

/**
 * Experimental session ownership: acquire asynchronously, then keep the
 * synchronous compare/write path while the browser holds the exclusive lock.
 * The caller must release the lease on every exit path. Old handles cannot
 * mutate storage after release. All other writers must cooperate.
 */
export async function acquireRecoveryLease(
  locks: LockManager | null = typeof navigator !== 'undefined' ? navigator.locks ?? null : null,
): Promise<RecoveryLeaseResult> {
  if (!locks) return { status: 'unsupported' };
  return new Promise<RecoveryLeaseResult>((resolve, reject) => {
    let active = false;
    let finish: (() => void) | undefined;
    const request = locks.request(STUDIO_RECOVERY_LOCK, { mode: 'exclusive', ifAvailable: true }, lock => {
      if (!lock) {
        resolve({ status: 'busy' });
        return;
      }
      active = true;
      return new Promise<void>(release => {
        finish = release;
        resolve({
          status: 'acquired',
          lease: {
            commit: (expected, replacement) => active
              ? commitRecoverySnapshot(expected, replacement)
              : { status: 'released' },
            release: async () => {
              active = false;
              finish?.();
              // DOM typings can model the callback promise as a nested
              // promise. Await completion without exposing its return type.
              await request;
            },
          },
        });
      });
    });
    void request.catch(error => {
      active = false;
      reject(error);
    });
  });
}
