// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { getRoleplaySnapshotHash } from '@/lib/roleplay-library';
import { prepareCompleteLegacyLibraryEvidence as prepare } from './legacy-library-complete-evidence';

const origin = 'https://fixture.example.invalid';
const url = (n: number) => origin + '/storage/v1/object/public/roleplay-audio/base/fixture/' + n + '.mp3';
const ref = (n: number) => 'private-base/123e4567-e89b-42d3-a456-426614174000/' + n + '.mp3';
const request = (n: number) => '123e4567-e89b-42d3-a456-' + String(n+1).padStart(12,'0');
const scenarios = () => [0,1].map(order => ({
  order, title: 'Synthetic ' + order, baseAudioUrl: url(order),
  durationLimitSec: 30, scriptPrompt: 'Fixture', expectedKeys: ['synthetic'],
  studioTurn: order+1, studioLanguage: 'es', studioSpeaker: 'speaker_1',
  sourceStartSec: order*10, sourceEndSec: (order+1)*10,
}));
type Evidence = Parameters<typeof prepare>[2][number];
const evidence = (n: number): Evidence => ({
  sourceUrl: url(n), destinationReference: ref(n), mime: 'audio/mpeg', sizeBytes: 16,
  sha256: 'a'.repeat(64), requestId: request(n), expectedVersion: 2,
  latest: { requestId: request(n), version: 2, outcome: 'MATCHED', observedSize: 16, observedDigest: 'a'.repeat(64) },
});
const run = (rows: readonly Evidence[], items = scenarios(), metadata: string[] = []) =>
  prepare(origin, items, rows, [getRoleplaySnapshotHash(items)], metadata);

describe('complete legacy library evidence rehearsal', () => {
  it('derives a deterministic replacement fingerprint changing only the audio references', () => {
    const items = scenarios();
    const result = run([evidence(1),evidence(0)], [...items].reverse());
    const next = getRoleplaySnapshotHash(items.map(s => ({ ...s, baseAudioUrl: ref(s.order) })));
    expect(result).toEqual({ status: 'PREPARED', previous: getRoleplaySnapshotHash(items), replacement: next,
      bindings: [0,1].map(order => ({ order, destinationReference: ref(order), requestId: request(order), observationVersion: 2 })),
      activationAuthorized: false });
    expect(Object.isFrozen(result)).toBe(true);
    if (result.status !== 'PREPARED') throw new Error('Expected fixture plan');
    expect(Object.isFrozen(result.bindings)).toBe(true);
    expect(Object.isFrozen(result.bindings[0])).toBe(true);
    expect(items[0].baseAudioUrl).toBe(url(0));
  });

  it('preserves sharing of one source object across scenarios', () => {
    const items = scenarios().map(s => ({ ...s, baseAudioUrl: url(0) }));
    const result = run([evidence(0)], items);
    expect(result.status).toBe('PREPARED');
    if (result.status === 'PREPARED') expect(result.bindings.map(b => b.destinationReference)).toEqual([ref(0),ref(0)]);
  });

  it('requires exactly the distinct source set, with no missing or unrelated evidence', () => {
    expect(run([evidence(0)]).status).toBe('INCOMPLETE_EVIDENCE');
    expect(run([evidence(0),evidence(2)]).status).toBe('INCOMPLETE_EVIDENCE');
    expect(run([evidence(0),evidence(1),evidence(2)]).status).toBe('INCOMPLETE_EVIDENCE');
  });

  it('rejects duplicate source, destination convergence and reused request IDs', () => {
    expect(run([evidence(0),evidence(0)]).status).toBe('CONFLICT');
    expect(run([evidence(0),{ ...evidence(1), destinationReference: ref(0) }]).status).toBe('CONFLICT');
    expect(run([evidence(0),{ ...evidence(1), requestId: request(0) }]).status).toBe('CONFLICT');
  });

  it('rejects stale versions, later uncertainty, wrong claim, size or digest', () => {
    const row = evidence(1);
    for (const latest of [
      { ...row.latest, version: 1 }, { ...row.latest, version: 3 },
      { ...row.latest, outcome: 'RECONCILIATION_REQUIRED' as const, observedSize: null, observedDigest: null },
      { ...row.latest, requestId: request(0) },
      { ...row.latest, observedSize: 17 }, { ...row.latest, observedDigest: 'b'.repeat(64) },
    ]) expect(run([evidence(0),{ ...row, latest }])).toEqual({ status:'UNVERIFIED', activationAuthorized:false });
  });

  it('rejects occupied catalog and detached metadata fingerprints', () => {
    const items = scenarios();
    const next = getRoleplaySnapshotHash(items.map(s => ({ ...s, baseAudioUrl: ref(s.order) })));
    expect(run([evidence(0),evidence(1)],items,[next]).status).toBe('CONFLICT');
    expect(prepare(origin,items,[evidence(0),evidence(1)],
      [getRoleplaySnapshotHash(items),next],[]).status).toBe('CONFLICT');
  });

  it('rejects invalid scope, duplicate scenario order and malformed version', () => {
    const items = scenarios();
    expect(run([evidence(0),evidence(1)],items.map(s => ({ ...s, order: 0 }))).status).toBe('INVALID_INPUT');
    expect(run([evidence(0),{ ...evidence(1), expectedVersion: 0 }]).status).toBe('INVALID_INPUT');
    expect(run([evidence(0),{ ...evidence(1), destinationReference: ref(25) }]).status).toBe('INVALID_INPUT');
  });
});
