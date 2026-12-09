// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { inspectBoundLegacyAudio as inspect } from './legacy-audio-bound-evidence';

const origin = 'https://project.example.invalid';
const prefix = origin + '/storage/v1/object/public/roleplay-audio/';
const reference = 'private-base/123e4567-e89b-42d3-a456-426614174000/0.mp3';
const data = new TextEncoder().encode('synthetic-mp3-fixture');
const scope = () => ({ projectUrl: origin, sourceUrl: prefix + 'base/example/0.mp3',
  destinationReference: reference, mime: 'audio/mpeg', sizeBytes: data.length });
const stream = (bytes = data) => new ReadableStream<Uint8Array>({
  start(controller) { controller.enqueue(bytes.slice()); controller.close(); },
});

describe('review-only evidence bound to legacy audio object identities', () => {
  it('uses exact bucket, origin and path for each independent read', async () => {
    const read = vi.fn(async (_object: { bucket: string; origin: string; path: string }, _signal: AbortSignal) => stream());
    const result = await inspect(scope(), read);
    const source = { origin, bucket: 'roleplay-audio', path: 'base/example/0.mp3' };
    const destination = { origin, bucket: 'roleplay-audio-private', path: 'base/123e4567-e89b-42d3-a456-426614174000/0.mp3' };
    expect(read.mock.calls.map(([object]) => object)).toEqual([source, destination, source]);
    expect(result).toEqual({ status: 'MATCHED', source, destination, mime: 'audio/mpeg',
      sizeBytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), activationAuthorized: false });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(read.mock.calls[0][0])).toBe(true);
    expect(Object.isFrozen(read.mock.calls[1][0])).toBe(true);
  });

  it('rejects unsafe aliases, foreign hosts, wrong buckets, noncanonical references and mismatched MIME before reads', async () => {
    const read = vi.fn(async () => stream());
    for (const bad of [
      { projectUrl: origin + '/other' }, { projectUrl: 'http://project.example.invalid' },
      { sourceUrl: prefix + 'base/../base/example/0.mp3' },
      { sourceUrl: prefix + 'base/example/0.mp3?token=synthetic' },
      { sourceUrl: prefix + 'base/example/0.mp3#fragment' },
      { sourceUrl: prefix + 'base/example/%30.mp3' },
      { sourceUrl: prefix + 'responses/example/0.mp3' },
      { sourceUrl: scope().sourceUrl.replace('project.example.invalid', 'other.example.invalid') },
      { sourceUrl: scope().sourceUrl.replace('roleplay-audio/', 'another-bucket/') },
      { sourceUrl: scope().sourceUrl.replace('https://', 'https://synthetic@') },
      { sourceUrl: scope().sourceUrl + '\n' },
      { destinationReference: reference + '\n' }, { destinationReference: reference.replace('/0.mp3','/25.mp3') },
      { destinationReference: reference.replace('.mp3','.wav') },
      { mime: 'audio/wav' }, { sizeBytes: 0 },
    ]) expect(await inspect({ ...scope(), ...bad }, read)).toEqual({
      status: 'INVALID_SCOPE', activationAuthorized: false,
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('captures scope before a mutable caller can replace the destination', async () => {
    const input = scope();
    const read = vi.fn(async (_object: { path: string }) => {
      input.destinationReference = reference.replace('/0.mp3','/1.mp3');
      input.sourceUrl = prefix + 'base/other/0.mp3';
      input.mime = 'audio/wav';
      input.sizeBytes = 1;
      return stream();
    });
    const result = await inspect(input, read);
    expect(result.status).toBe('MATCHED');
    expect(read.mock.calls.map(([object]) => object.path)).toEqual([
      'base/example/0.mp3', 'base/123e4567-e89b-42d3-a456-426614174000/0.mp3', 'base/example/0.mp3',
    ]);
  });

  it('does not return object identifiers or a digest on verification failure', async () => {
    const read = vi.fn(async (object: { bucket: string }) => {
      if (object.bucket === 'roleplay-audio-private') throw new Error('synthetic-sensitive-provider-error');
      return stream();
    });
    expect(await inspect(scope(), read)).toEqual({ status: 'UNVERIFIED', activationAuthorized: false });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('rejects different destination bytes even if its object identity is valid', async () => {
    const read = vi.fn(async (object: { bucket: string }) =>
      stream(object.bucket === 'roleplay-audio-private' ? new Uint8Array(data.length) : data));
    expect(await inspect(scope(), read)).toEqual({ status: 'UNVERIFIED', activationAuthorized: false });
  });

  it('does not read an already-cancelled operation', async () => {
    const controller = new AbortController();
    controller.abort();
    const read = vi.fn(async () => stream());
    expect(await inspect(scope(), read, controller.signal)).toEqual({ status: 'UNVERIFIED', activationAuthorized: false });
    expect(read).not.toHaveBeenCalled();
  });
});
