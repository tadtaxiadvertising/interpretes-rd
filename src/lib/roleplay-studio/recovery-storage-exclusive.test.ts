// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { acquireRecoveryLease } from './recovery-storage-exclusive';
import { STUDIO_RECOVERY_KEY } from './recovery';

function delayedGrant() {
  let grant: ((lock: Lock | null) => void | Promise<void>) | undefined;
  let complete: Promise<void> | undefined;
  const request = vi.fn((_name: string, _options: LockOptions, callback: (lock: Lock | null) => void | Promise<void>) => {
    grant = callback;
    return new Promise<void>((resolve, reject) => {
      complete = Promise.resolve().then(async () => {
        // The test controls grant delivery; the lock promise settles only
        // when the callback has finished.
        await gate;
        await grant?.({ name: 'test', mode: 'exclusive' } as Lock);
      }).then(resolve, reject);
    });
  });
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  return { locks: { request } as unknown as LockManager, request, deliver: async () => { open(); await complete; } };
}

afterEach(() => localStorage.clear());

describe('experimental recovery lease cancellation', () => {
  it('does not request a lock for a pre-cancelled operation', async () => {
    const fake = delayedGrant();
    const controller = new AbortController();
    controller.abort();
    expect(await acquireRecoveryLease(fake.locks, controller.signal)).toEqual({status:'cancelled'});
    expect(fake.request).not.toHaveBeenCalled();
  });

  it('rejects a late grant after cancelling a pending acquisition', async () => {
    const fake = delayedGrant();
    const controller = new AbortController();
    const result = acquireRecoveryLease(fake.locks, controller.signal);
    controller.abort();
    expect(await result).toEqual({status:'cancelled'});
    await fake.deliver();
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBeNull();
  });

  it('revokes an active lease synchronously and releases the underlying request', async () => {
    const controller = new AbortController();
    const locks = {
      request: (_name: string, _options: LockOptions, callback: (lock: Lock) => void | Promise<void>) =>
        Promise.resolve().then(() => callback({name:'test',mode:'exclusive'} as Lock)),
    } as unknown as LockManager;
    const result = await acquireRecoveryLease(locks, controller.signal);
    if (result.status !== 'acquired') throw new Error('Expected acquired lease');
    expect(result.lease.commit(null, 'original')).toEqual({status:'saved'});
    controller.abort();
    expect(result.lease.commit('original', null)).toEqual({status:'released'});
    await result.lease.release();
    await result.lease.release();
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe('original');
  });

  it('propagates a rejected lock request without writing', async () => {
    const locks = {request: vi.fn().mockRejectedValue(new Error('lock unavailable'))} as unknown as LockManager;
    await expect(acquireRecoveryLease(locks, new AbortController().signal)).rejects.toThrow('lock unavailable');
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBeNull();
  });
});
