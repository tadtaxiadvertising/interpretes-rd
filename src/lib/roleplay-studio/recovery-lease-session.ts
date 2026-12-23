import { acquireRecoveryLease, type RecoveryLease, type RecoveryLeaseResult } from './recovery-storage-exclusive';

type Acquire = (signal: AbortSignal) => Promise<RecoveryLeaseResult>;
type Attempt = { controller: AbortController; lease?: RecoveryLease; handedOff?: boolean };

/**
 * Experimental owner for one editor lifecycle. The caller must stop it before
 * replacing the project or leaving the editor, after any required final flush.
 * This does not coordinate the legacy writer. An explicit handoff revokes
 * editor access and returns the only recipient handle; the recipient must
 * release it on every exit. The underlying browser lock is not reacquired.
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
    return !current?.handedOff && current?.lease
      ? current.lease.commit(expected, replacement)
      : { status: 'released' };
  }

  async function stopAttempt(attempt: Attempt): Promise<void> {
    if (current !== attempt) return;
    current = undefined;
    // Invalidate the session synchronously before awaiting browser release.
    attempt.controller.abort();
    await attempt.lease?.release();
  }

  async function stop(): Promise<void> {
    const attempt = current;
    if (attempt && !attempt.handedOff) await stopAttempt(attempt);
  }

  // Bind a receipt writer to this exact acquisition, not to whatever
  // project happens to own the session later. Never fall back to storage.
  function captureCommit(): RecoveryLease['commit'] | null {
    const attempt = current;
    const lease = attempt?.lease;
    if (!attempt || !lease || attempt.handedOff) return null;
    return (expected, replacement) => current === attempt && !attempt.handedOff
      ? lease.commit(expected, replacement)
      : { status: 'released' };
  }

  // Synchronous ownership transfer: no window where another tab can
  // acquire the lock. The outgoing editor cannot commit or release after
  // this point, including through its previously captured writer.
  function handoff(): RecoveryLease | null {
    const attempt = current;
    const lease = attempt?.lease;
    if (!attempt || !lease || attempt.handedOff) return null;
    attempt.handedOff = true;
    return {
      commit: (expected, replacement) => current === attempt
        ? lease.commit(expected, replacement)
        : { status: 'released' },
      release: () => stopAttempt(attempt),
    };
  }

  return { begin, commit, stop, captureCommit, handoff };
}
