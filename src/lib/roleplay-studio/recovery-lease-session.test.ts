import { describe, expect, it, vi } from 'vitest';
import { createRecoveryLeaseSession } from './recovery-lease-session';
import type { RecoveryLease, RecoveryLeaseResult } from './recovery-storage-exclusive';

function fakeLease() {
  return {
    commit: vi.fn<RecoveryLease['commit']>(() => ({ status: 'saved' })),
    release: vi.fn(async () => {}),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('experimental recovery session lifecycle', () => {
  it('scopes a captured writer to the exact acquisition, not a later session', async () => {
    const old = fakeLease(), next = fakeLease();
    const acquire = vi.fn<() => Promise<RecoveryLeaseResult>>()
      .mockResolvedValueOnce({ status: 'acquired', lease: old })
      .mockResolvedValueOnce({ status: 'acquired', lease: next });
    const session = createRecoveryLeaseSession(acquire);
    expect(session.captureCommit()).toBeNull();
    expect(await session.begin()).toBe('acquired');
    const writer = session.captureCommit()!;
    expect(writer(null, 'original')).toEqual({status:'saved'});
    await session.stop();
    expect(writer('original', null)).toEqual({status:'released'});
    expect(await session.begin()).toBe('acquired');
    expect(writer('original', null)).toEqual({status:'released'});
    expect(next.commit).not.toHaveBeenCalled();
    expect(session.captureCommit()?.('original','next')).toEqual({status:'saved'});
    expect(next.commit).toHaveBeenCalledExactlyOnceWith('original','next');
    await session.stop();
  });

  it('rejects repeated acquisition and writes while pending', async () => {
    const pending = deferred<RecoveryLeaseResult>();
    const lease = fakeLease();
    const acquire = vi.fn(() => pending.promise);
    const session = createRecoveryLeaseSession(acquire);
    const start = session.begin();
    expect(await session.begin()).toBe('busy');
    expect(session.commit(null, 'draft')).toEqual({ status: 'released' });
    pending.resolve({ status: 'acquired', lease });
    expect(await start).toBe('acquired');
    expect(await session.begin()).toBe('busy');
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(session.commit(null, 'draft')).toEqual({ status: 'saved' });
    await session.stop();
  });

  it('invalidates writes immediately before asynchronous release completes', async () => {
    const pending = deferred<void>();
    const lease = fakeLease();
    lease.release.mockReturnValue(pending.promise);
    const session = createRecoveryLeaseSession(async () => ({ status: 'acquired', lease }));
    expect(await session.begin()).toBe('acquired');
    const stopping = session.stop();
    expect(session.commit(null, 'stale')).toEqual({ status: 'released' });
    expect(lease.commit).not.toHaveBeenCalled();
    pending.resolve();
    await stopping;
    await session.stop();
    expect(lease.release).toHaveBeenCalledTimes(1);
  });

  it('releases a late grant without replacing the next project session', async () => {
    const first = deferred<RecoveryLeaseResult>();
    const old = fakeLease(), next = fakeLease();
    const acquire = vi.fn<(signal: AbortSignal) => Promise<RecoveryLeaseResult>>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ status: 'acquired', lease: next });
    const session = createRecoveryLeaseSession(acquire);
    const starting = session.begin();
    await session.stop();
    expect(acquire.mock.calls[0][0].aborted).toBe(true);
    expect(await session.begin()).toBe('acquired');
    first.resolve({ status: 'acquired', lease: old });
    expect(await starting).toBe('cancelled');
    expect(old.release).toHaveBeenCalledTimes(1);
    expect(session.commit(null, 'new')).toEqual({ status: 'saved' });
    expect(old.commit).not.toHaveBeenCalled();
    expect(next.commit).toHaveBeenCalledWith(null, 'new');
    await session.stop();
  });

  it.each(['busy', 'unsupported', 'cancelled'] as const)('permits another attempt after %s without granting writes', async status => {
    const lease = fakeLease();
    const acquire = vi.fn<() => Promise<RecoveryLeaseResult>>()
      .mockResolvedValueOnce({ status })
      .mockResolvedValueOnce({ status: 'acquired', lease });
    const session = createRecoveryLeaseSession(acquire);
    expect(await session.begin()).toBe(status);
    expect(session.commit(null, 'draft')).toEqual({ status: 'released' });
    expect(await session.begin()).toBe('acquired');
    await session.stop();
  });

  it('does not report an obsolete acquisition failure as a new project error', async () => {
    let reject!: (error: Error) => void;
    const first = new Promise<RecoveryLeaseResult>((_, fail) => { reject = fail; });
    const next = fakeLease();
    const acquire = vi.fn<() => Promise<RecoveryLeaseResult>>()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce({ status: 'acquired', lease: next });
    const session = createRecoveryLeaseSession(acquire);
    const starting = session.begin();
    await session.stop();
    expect(await session.begin()).toBe('acquired');
    reject(new Error('obsolete operation'));
    expect(await starting).toBe('cancelled');
    expect(session.commit(null, 'current')).toEqual({ status: 'saved' });
    await session.stop();
  });

  it('clears a failed acquisition and permits a later explicit attempt', async () => {
    const lease = fakeLease();
    const acquire = vi.fn<() => Promise<RecoveryLeaseResult>>()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce({ status: 'acquired', lease });
    const session = createRecoveryLeaseSession(acquire);
    await expect(session.begin()).rejects.toThrow('unavailable');
    expect(session.commit(null, 'draft')).toEqual({ status: 'released' });
    expect(await session.begin()).toBe('acquired');
    await session.stop();
  });
});
