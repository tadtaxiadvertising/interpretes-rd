import { describe, expect, it } from 'vitest';
import { classifyAudioOrphanReview, type AudioOrphanObservation } from './audio-orphan-review';

const hour = 3600000;
const now = Date.UTC(2026, 11, 10, 12);
const source = 'ci/session/response.webm';
const objectPath = 'ci/session/response.11111111-1111-4111-8111-111111111111.mp3';
const published = 'ci/session/response.22222222-2222-4222-8222-222222222222.mp3';
const base: AudioOrphanObservation = {
  scopeId: 'a'.repeat(64), bucket: 'roleplay-audio',
  observedAtMs: now - hour,
  inventoryComplete: true, referenceCoverageComplete: true,
  writersQuiesced: true, uncertainOperations: false,
  object: { path: objectPath, sizeBytes: 123, version: 'synthetic-v1', updatedAtMs: now - 48 * hour },
  referenceCount: 0, sourcePath: source, sourcePresent: true,
  jobStatus: 'COMPLETED', responseStatus: 'READY', responseSourcePath: source,
  publishedPath: published, publishedPresent: true,
};
const later: AudioOrphanObservation = { ...base, observedAtMs: now };
const check = (first: AudioOrphanObservation, second: AudioOrphanObservation, status: string) => {
  const result = classifyAudioOrphanReview(first, second, now);
  expect(result).toEqual({ status, deletionAuthorized: false, mutationAuthorized: false });
  expect(Object.isFrozen(result)).toBe(true);
};

describe('staged audio orphan evidence', () => {
  it('returns review only for concordant evidence and never includes paths or authorizes deletion', () => {
    check(base, later, 'REVIEW_ONLY');
  });

  it.each([
    { referenceCount: 1 },
    { publishedPath: objectPath },
  ])('preserves a positive reference in either observation: %j', changes => {
    check({ ...base, ...changes }, later, 'REFERENCED');
    check(base, { ...later, ...changes }, 'REFERENCED');
  });

  it.each([
    { jobStatus: 'PENDING' }, { jobStatus: 'PROCESSING' }, { responseStatus: 'PROCESSING' },
  ] as const)('preserves active work: %j', changes => {
    check({ ...base, ...changes }, later, 'ACTIVE');
    check(base, { ...later, ...changes }, 'ACTIVE');
  });

  it.each([
    { inventoryComplete: false }, { referenceCoverageComplete: false },
    { writersQuiesced: false }, { uncertainOperations: true },
    { sourcePresent: false }, { publishedPresent: false },
    { jobStatus: 'FAILED' }, { responseStatus: 'FAILED' },
    { responseSourcePath: 'ci/other.webm' }, { publishedPath: 'ci/other.mp3' },
    { scopeId: 'b'.repeat(64) }, { referenceCount: -1 },
    { observedAtMs: now + 1 }, { observedAtMs: now - 1 },
    { object: { ...base.object, version: 'synthetic-v2' } },
    { object: { ...base.object, sizeBytes: 124 } },
    { object: { ...base.object, updatedAtMs: now - 47 * hour } },
  ] as const)('rejects missing, changed, or contradictory evidence: %j', changes => {
    check(base, { ...later, ...changes }, 'UNRESOLVED');
  });

  it('rejects fresh objects and stale reports even with identical metadata', () => {
    const object = { ...base.object, updatedAtMs: now - 2 * hour };
    check({ ...base, object }, { ...later, object }, 'UNRESOLVED');
    check({ ...base, observedAtMs: now - 2 * hour }, { ...later, observedAtMs: now - hour }, 'UNRESOLVED');
  });

  it.each(['ci/session/response.mp3', 'ci/session/../response.11111111-1111-4111-8111-111111111111.mp3',
    'ci/session/response.11111111-1111-1111-8111-111111111111.mp3', 'ci/session/response%2Fother.mp3'])
  ('does not classify legacy or noncanonical paths as attempts: %s', path => {
    const object = { ...base.object, path };
    check({ ...base, object }, { ...later, object }, 'UNRESOLVED');
  });

  it('fails closed on malformed runtime input and excludes other buckets', () => {
    check(base, null as unknown as AudioOrphanObservation, 'UNRESOLVED');
    check(base, { ...later, bucket: 'roleplay-audio-private' } as unknown as AudioOrphanObservation, 'UNRESOLVED');
    check(base, { ...later, object: { ...later.object, version: '' } }, 'UNRESOLVED');
    check(base, { ...later, object: { ...later.object, sizeBytes: 0 } }, 'UNRESOLVED');
  });
});
