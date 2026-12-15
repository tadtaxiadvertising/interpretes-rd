import { acquireRecoveryLease, type RecoveryLease, type RecoveryLeaseResult } from './recovery-storage-exclusive';

type Acquire = (signal: AbortSignal) => Promise<RecoveryLeaseResult>;
type Attempt = { controller: AbortController; lease?: RecoveryLease };

/**
 * Experimental owner for one editor lifecycle. The caller must stop it before
 * replacing the project or leaving the editor, after any required final flush.
 * This does not coordinate the legacy writer or transfer ownership to a form.
 */
export function createRecoveryLeaseSession(
  acquire: Acquire = signal => acquireRecoveryLease(undefined, signal),
) {
  let current: Attempt | undefined;

  async function begin(): Promise<RecoveryLeaseResult['status']> {
    if (current) return 'busy';
    const attempt: Attempt = { controller: new AbortController() };
    current = attempt;
    try {
      const result = await acquire(attempt.controller.signal);
      if (current !== attempt || attempt.controller.signal.aborted) {
        // Defensive release even if the acquisition provider returned a late
        // grant instead of respecting cancellation.
        if (result.status === 'acquired') await result.lease.release();
        return 'cancelled';
      }
      if (result.status === 'acquired') attempt.lease = result.lease;
      else current = undefined;
      return result.status;
    } catch (error) {
      if (current !== attempt || attempt.controller.signal.aborted) return 'cancelled';
      current = undefined;
      throw error;
    }
  }

  function commit(expected: string | null, replacement: string | null): ReturnType<RecoveryLease['commit']> {
    return current?.lease?.commit(expected, replacement) ?? { status: 'released' };
  }

  async function stop(): Promise<void> {
    const attempt = current;
    current = undefined;
    if (!attempt) return;
    // Invalidate the session synchronously before awaiting browser release.
    attempt.controller.abort();
    await attempt.lease?.release();
  }

  // Bind a receipt writer to this exact acquisition, not to whatever
  // project happens to own the session later. Never fall back to storage.
  function captureCommit(): RecoveryLease['commit'] | null {
    const attempt = current;
    const lease = attempt?.lease;
    if (!attempt || !lease) return null;
    return (expected, replacement) => current === attempt
      ? lease.commit(expected, replacement)
      : { status: 'released' };
  }

  return { begin, commit, stop, captureCommit };
}
