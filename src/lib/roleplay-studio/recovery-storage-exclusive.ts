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
  | { status: 'busy' | 'unsupported' | 'cancelled' };

/**
 * Experimental session ownership: acquire asynchronously, then keep the
 * synchronous compare/write path while the browser holds the exclusive lock.
 * The caller must release the lease on every exit path. Old handles cannot
 * mutate storage after release. All other writers must cooperate.
 * An optional signal cancels a pending acquisition or revokes an active lease.
 * Do not combine a Web Locks request signal with ifAvailable.
 */
export async function acquireRecoveryLease(
  locks: LockManager | null = typeof navigator !== 'undefined' ? navigator.locks ?? null : null,
  signal?: AbortSignal,
): Promise<RecoveryLeaseResult> {
  return acquireRecoverySlotLease(STUDIO_RECOVERY_LOCK, commitRecoverySnapshot, locks, signal);
}

/** Internal primitive: keep the lock and its synchronous writer paired for
 * the entire acquisition. The caller supplies a fixed namespace adapter. */
export async function acquireRecoverySlotLease(
  lockName: string,
  commit: typeof commitRecoverySnapshot,
  locks: LockManager | null,
  signal?: AbortSignal,
): Promise<RecoveryLeaseResult> {
  if (signal?.aborted) return { status: 'cancelled' };
  if (!locks) return { status: 'unsupported' };
  return new Promise<RecoveryLeaseResult>((resolve, reject) => {
    let active = false;
    let cancelled = false;
    let finish: (() => void) | undefined;
    const cleanup = () => signal?.removeEventListener('abort', cancel);
    const revoke = () => {
      active = false;
      cleanup();
      finish?.();
    };
    const cancel = () => {
      cancelled = true;
      revoke();
      // If already acquired, the original promise stays resolved, but the
      // lease becomes unusable immediately. A late grant cannot reactivate it.
      resolve({ status: 'cancelled' });
    };
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) {
      cancel();
      return;
    }
    try {
      const request = locks.request(lockName, { mode: 'exclusive', ifAvailable: true }, lock => {
        if (cancelled) return;
        if (!lock) {
          cleanup();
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
                ? commit(expected, replacement)
                : { status: 'released' },
              release: async () => {
                revoke();
                // Await completion without exposing DOM callback return types.
                await request;
              },
            },
          });
        });
      });
      void request.catch(error => {
        revoke();
        reject(error);
      });
    } catch (error) {
      revoke();
      reject(error);
    }
  });
}
