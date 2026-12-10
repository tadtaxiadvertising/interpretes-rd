// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  ROLEPLAY_WORKER_BASE_POLL_MS,
  ROLEPLAY_WORKER_IDLE_GRACE_POLLS,
  ROLEPLAY_WORKER_IDLE_POLL_MS,
  ROLEPLAY_WORKER_STALE_CLEANUP_MS,
  nextRoleplayWorkerIdleDelayMs,
  shouldRunRoleplayWorkerStaleCleanup,
  waitForRoleplayWorkerPoll,
  runRoleplayWorkerCycle,
} from './roleplay-audio-worker-polling';

describe('Roleplay audio worker low-cost polling policy', () => {
  it('checks promptly for new work during the first six idle polls', () => {
    for (let count = 1; count <= ROLEPLAY_WORKER_IDLE_GRACE_POLLS; count++) {
      expect(nextRoleplayWorkerIdleDelayMs(count)).toBe(ROLEPLAY_WORKER_BASE_POLL_MS);
    }
  });

  it('backs off only after the idle grace period, without unbounded delays', () => {
    for (const count of [7, 8, 30, 100_000]) {
      expect(nextRoleplayWorkerIdleDelayMs(count)).toBe(ROLEPLAY_WORKER_IDLE_POLL_MS);
    }
    expect(ROLEPLAY_WORKER_IDLE_POLL_MS).toBeLessThanOrEqual(30_000);
  });

  it('runs stale-lease cleanup on startup and on the minute boundary, not every poll', () => {
    const initial = 1_800_000_000_000;
    expect(shouldRunRoleplayWorkerStaleCleanup(initial, null)).toBe(true);
    expect(shouldRunRoleplayWorkerStaleCleanup(initial + 10_000, initial)).toBe(false);
    expect(shouldRunRoleplayWorkerStaleCleanup(initial + 59_999, initial)).toBe(false);
    expect(shouldRunRoleplayWorkerStaleCleanup(initial + ROLEPLAY_WORKER_STALE_CLEANUP_MS, initial)).toBe(true);
    expect(shouldRunRoleplayWorkerStaleCleanup(initial + 120_000, initial + 60_000)).toBe(true);
  });

  it('does not mark a cleanup successful if it has not run', () => {
    // The caller updates lastSuccessfulCleanupMs only after await completes.
    expect(shouldRunRoleplayWorkerStaleCleanup(1_800_000_000_000, null)).toBe(true);
    expect(shouldRunRoleplayWorkerStaleCleanup(1_800_000_010_000, null)).toBe(true);
  });

  it('interrupts an idle 30-second wait immediately during shutdown', async () => {
    const shutdown = new AbortController();
    const wait = waitForRoleplayWorkerPoll(30_000, shutdown.signal);
    shutdown.abort();
    await expect(wait).resolves.toBeUndefined();
  });

  it('handles an already-aborted signal without scheduling another poll', async () => {
    const shutdown = new AbortController();
    shutdown.abort();
    await expect(waitForRoleplayWorkerPoll(30_000, shutdown.signal)).resolves.toBeUndefined();
  });

  it('allows an ordinary short wait and rejects invalid intervals safely', async () => {
    await expect(waitForRoleplayWorkerPoll(1, new AbortController().signal)).resolves.toBeUndefined();
    const shutdown = new AbortController();
    for (const invalid of [-1, NaN, Infinity, 0.5]) {
      await expect(waitForRoleplayWorkerPoll(invalid, shutdown.signal)).rejects.toThrow('INVALID_WORKER_POLL_DELAY');
    }
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('Roleplay worker shutdown drain boundaries', () => {
  const operations = () => ({
    cleanup: vi.fn(async () => {}),
    reconcile: vi.fn(async () => {}),
    claim: vi.fn(async (): Promise<string | null> => 'claimed-job'),
    process: vi.fn(async (_job: string) => {}),
  });

  it('does not begin maintenance or claim after a stop signal', async () => {
    const controller = new AbortController();
    const ops = operations();
    controller.abort();
    expect(await runRoleplayWorkerCycle(controller.signal, ops)).toBe('stopped');
    for (const op of Object.values(ops)) expect(op).not.toHaveBeenCalled();
  });

  it.each(['cleanup', 'reconcile'] as const)('stops after an in-flight %s settles without starting a claim', async phase => {
    const controller = new AbortController();
    const ops = operations();
    const entered = deferred<void>();
    const release = deferred<void>();
    ops[phase].mockImplementation(async () => {
      entered.resolve(undefined);
      await release.promise;
    });
    const cycle = runRoleplayWorkerCycle(controller.signal, ops);
    await entered.promise;
    controller.abort();
    release.resolve(undefined);
    expect(await cycle).toBe('stopped');
    if (phase === 'cleanup') expect(ops.reconcile).not.toHaveBeenCalled();
    expect(ops.claim).not.toHaveBeenCalled();
    expect(ops.process).not.toHaveBeenCalled();
  });

  it('drains a claim returned after shutdown rather than abandoning its lease', async () => {
    const controller = new AbortController();
    const ops = operations();
    const entered = deferred<void>();
    const claim = deferred<string | null>();
    const processing = deferred<void>();
    const release = deferred<void>();
    ops.claim.mockImplementation(async () => {
      entered.resolve(undefined);
      return claim.promise;
    });
    ops.process.mockImplementation(async () => {
      processing.resolve(undefined);
      await release.promise;
    });
    const cycle = runRoleplayWorkerCycle(controller.signal, ops);
    await entered.promise;
    controller.abort();
    claim.resolve('claimed-job');
    await processing.promise;
    expect(ops.process).toHaveBeenCalledExactlyOnceWith('claimed-job');
    release.resolve(undefined);
    expect(await cycle).toBe('worked');
    expect(await runRoleplayWorkerCycle(controller.signal, ops)).toBe('stopped');
    expect(ops.claim).toHaveBeenCalledOnce();
  });

  it('stops after an empty in-flight claim', async () => {
    const controller = new AbortController();
    const ops = operations();
    ops.claim.mockImplementation(async () => {
      controller.abort();
      return null;
    });
    expect(await runRoleplayWorkerCycle(controller.signal, ops)).toBe('stopped');
    expect(ops.process).not.toHaveBeenCalled();
  });

  it('preserves normal idle and successful cycles and propagates failures', async () => {
    const controller = new AbortController();
    const ops = operations();
    ops.claim.mockResolvedValueOnce(null);
    expect(await runRoleplayWorkerCycle(controller.signal, ops)).toBe('idle');
    expect(await runRoleplayWorkerCycle(controller.signal, ops)).toBe('worked');
    ops.process.mockRejectedValueOnce(new Error('synthetic processing failure'));
    await expect(runRoleplayWorkerCycle(controller.signal, ops)).rejects.toThrow('synthetic processing failure');
    expect(ops.process).toHaveBeenCalledTimes(2);
  });
});
