// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startRoleplayAudioHeartbeat } from './roleplay-audio-worker-polling';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('Roleplay worker heartbeat drain', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it('stops before the first renewal', async () => {
    const renew = vi.fn(async () => true);
    const heartbeat = startRoleplayAudioHeartbeat(renew, 10);
    expect(await heartbeat.stop()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(renew).not.toHaveBeenCalled();
  });

  it('prevents overlap and waits for a pending successful renewal', async () => {
    const gate = deferred<boolean>();
    const renew = vi.fn(() => gate.promise);
    const heartbeat = startRoleplayAudioHeartbeat(renew, 10);
    await vi.advanceTimersByTimeAsync(100);
    expect(renew).toHaveBeenCalledTimes(1);
    const closed = vi.fn();
    const stopping = heartbeat.stop().then(result => { closed(result); return result; });
    await vi.advanceTimersByTimeAsync(100);
    expect(closed).not.toHaveBeenCalled();
    gate.resolve(true);
    expect(await stopping).toBe(true);
    expect(await heartbeat.stop()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it.each(['false', 'reject'] as const)('observes a pending %s before completion', async outcome => {
    const gate = deferred<boolean>();
    const renew = vi.fn(() => gate.promise);
    const heartbeat = startRoleplayAudioHeartbeat(renew, 10);
    await vi.advanceTimersByTimeAsync(10);
    const stopping = heartbeat.stop();
    if (outcome === 'false') gate.resolve(false);
    else gate.reject(new Error('synthetic private provider error'));
    expect(await stopping).toBe(false);
    expect(await heartbeat.stop()).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('fails closed after synchronous renewal failure', async () => {
    const renew = vi.fn(() => { throw new Error('synthetic'); });
    const heartbeat = startRoleplayAudioHeartbeat(renew, 10);
    await vi.advanceTimersByTimeAsync(100);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(await heartbeat.stop()).toBe(false);
  });

  it('drains one renewal for simultaneous stop calls', async () => {
    const gate = deferred<boolean>();
    const renew = vi.fn(() => gate.promise);
    const heartbeat = startRoleplayAudioHeartbeat(renew, 10);
    await vi.advanceTimersByTimeAsync(10);
    const a = heartbeat.stop();
    const b = heartbeat.stop();
    gate.resolve(false);
    expect(await Promise.all([a, b])).toEqual([false, false]);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid timer intervals', () => {
    for (const ms of [0, -1, 1.5, NaN, Infinity, 2147483648]) {
      expect(() => startRoleplayAudioHeartbeat(async () => true, ms)).toThrow('INVALID_WORKER_HEARTBEAT_INTERVAL');
    }
  });

  it('continues periodic renewal after a settled success, until stopped', async () => {
    const renew = vi.fn(async () => true);
    const heartbeat = startRoleplayAudioHeartbeat(renew, 10);
    await vi.advanceTimersByTimeAsync(30);
    expect(renew).toHaveBeenCalledTimes(3);
    expect(await heartbeat.stop()).toBe(true);
    await vi.advanceTimersByTimeAsync(30);
    expect(renew).toHaveBeenCalledTimes(3);
  });
});
