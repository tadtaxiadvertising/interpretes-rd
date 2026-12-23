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
  it('transfers ownership without releasing the browser lock and revokes old writers', async () => {
    const lease = fakeLease();
    const acquire = vi.fn(async (): Promise<RecoveryLeaseResult> => ({ status: 'acquired', lease }));
    const session = createRecoveryLeaseSession(acquire);
    expect(session.handoff()).toBeNull();
    expect(await session.begin()).toBe('acquired');
    const editor = session.captureCommit()!;
    const recipient = session.handoff()!;
    expect(recipient).not.toBeNull();
    expect(session.handoff()).toBeNull();
    expect(session.captureCommit()).toBeNull();
    expect(editor(null, 'old')).toEqual({ status: 'released' });
    expect(session.commit(null, 'old')).toEqual({ status: 'released' });
    await session.stop();
    expect(lease.release).not.toHaveBeenCalled();
    expect(await session.begin()).toBe('busy');
    expect(recipient.commit(null, 'receipt')).toEqual({ status: 'saved' });
    expect(lease.commit).toHaveBeenCalledExactlyOnceWith(null, 'receipt');
    expect(acquire).toHaveBeenCalledTimes(1);
    await recipient.release();
    await recipient.release();
    expect(lease.release).toHaveBeenCalledTimes(1);
    expect(recipient.commit('receipt', null)).toEqual({ status: 'released' });
  });

  it('does not allow a previous recipient to release or write into a new acquisition', async () => {
    const old = fakeLease(), next = fakeLease();
    const acquire = vi.fn<() => Promise<RecoveryLeaseResult>>()
      .mockResolvedValueOnce({ status: 'acquired', lease: old })
      .mockResolvedValueOnce({ status: 'acquired', lease: next });
    const session = createRecoveryLeaseSession(acquire);
    expect(await session.begin()).toBe('acquired');
    const recipient = session.handoff()!;
    await recipient.release();
    expect(await session.begin()).toBe('acquired');
    await recipient.release();
    expect(recipient.commit(null, 'stale')).toEqual({ status: 'released' });
    expect(next.release).not.toHaveBeenCalled();
    expect(next.commit).not.toHaveBeenCalled();
    expect(session.commit(null, 'new')).toEqual({ status: 'saved' });
    await session.stop();
  });

  it('refuses to transfer an acquisition that has not completed', async () => {
    const pending = deferred<RecoveryLeaseResult>();
    const lease = fakeLease();
    const session = createRecoveryLeaseSession(() => pending.promise);
    const starting = session.begin();
    expect(session.handoff()).toBeNull();
    await session.stop();
    pending.resolve({ status: 'acquired', lease });
    expect(await starting).toBe('cancelled');
    expect(lease.release).toHaveBeenCalledTimes(1);
  });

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
