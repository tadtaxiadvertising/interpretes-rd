// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { inspectLegacyAudioByteEquivalence as inspect } from './legacy-audio-byte-equivalence';
import { ROLEPLAY_DIRECT_UPLOAD_MAX_FILE_BYTES } from './direct-upload-contract';

const bytes = new TextEncoder().encode('synthetic audio fixture');
const modified = Uint8Array.from(bytes);
modified[0] ^= 255;
function stream(data: Uint8Array, step = 4) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < data.length; i += step) controller.enqueue(data.slice(i, i + step));
      controller.close();
    },
  });
}

describe('review-only legacy audio byte equivalence', () => {
  it('reads source, destination, then a fresh source independently', async () => {
    const events: string[] = [];
    const source = vi.fn(async () => { events.push('source'); return stream(bytes); });
    const destination = vi.fn(async () => { events.push('destination'); return stream(bytes, 7); });
    const result = await inspect(bytes.length, source, destination);
    expect(events).toEqual(['source', 'destination', 'source']);
    expect(result).toEqual({
      status: 'MATCHED', sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'), activationAuthorized: false,
    });
    expect(Object.isFrozen(result)).toBe(true);
  });
  it('rejects destination substitutions, truncation and overflow', async () => {
    for (const bad of [modified, bytes.slice(1), new Uint8Array(bytes.length + 1)]) {
      const source = vi.fn(async () => stream(bytes));
      expect(await inspect(bytes.length, source, async () => stream(bad))).toEqual({
        status: 'DESTINATION_UNVERIFIED', activationAuthorized: false,
      });
      expect(source).toHaveBeenCalledOnce();
    }
  });
  it('rejects an invalid source before reading the destination', async () => {
    const destination = vi.fn(async () => stream(bytes));
    for (const bad of [bytes.slice(1), new Uint8Array(bytes.length + 1)]) {
      expect(await inspect(bytes.length, async () => stream(bad), destination)).toEqual({
        status: 'SOURCE_UNVERIFIED', activationAuthorized: false,
      });
    }
    expect(destination).not.toHaveBeenCalled();
  });
  it('rejects a changed source after a matching destination observation', async () => {
    const source = vi.fn(async () => stream(bytes)).mockImplementationOnce(async () => stream(bytes))
      .mockImplementationOnce(async () => stream(modified));
    expect(await inspect(bytes.length, source, async () => stream(bytes))).toEqual({
      status: 'SOURCE_RECHECK_FAILED', activationAuthorized: false,
    });
  });
  it('does not expose provider exceptions or return partial digest evidence', async () => {
    const source = async () => stream(bytes);
    const result = await inspect(bytes.length, source, async () => { throw new Error('synthetic-private-token'); });
    expect(result).toEqual({ status: 'DESTINATION_UNVERIFIED', activationAuthorized: false });
  });
  it('rejects invalid bounds, the identical port, and pre-aborted reads', async () => {
    const source = vi.fn(async () => stream(bytes));
    const destination = vi.fn(async () => stream(bytes));
    for (const size of [0, -1, 1.5, Infinity, ROLEPLAY_DIRECT_UPLOAD_MAX_FILE_BYTES + 1]) {
      expect((await inspect(size, source, destination)).status).toBe('INVALID_EXPECTATION');
    }
    expect((await inspect(bytes.length, source, source)).status).toBe('INVALID_EXPECTATION');
    const controller = new AbortController();
    controller.abort();
    expect((await inspect(bytes.length, source, destination, controller.signal)).status).toBe('CANCELLED');
    expect(source).not.toHaveBeenCalled();
    expect(destination).not.toHaveBeenCalled();
  });
  it('cancels an open source read and never opens the destination', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const destination = vi.fn(async () => stream(bytes));
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const pending = inspect(bytes.length, async () => new ReadableStream<Uint8Array>({
      pull() { entered(); }, cancel,
    }), destination, controller.signal);
    await started;
    controller.abort();
    expect(await pending).toEqual({ status: 'CANCELLED', activationAuthorized: false });
    expect(cancel).toHaveBeenCalledOnce();
    expect(destination).not.toHaveBeenCalled();
  });
});
