// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { getRoleplaySnapshotHash } from '@/lib/roleplay-library';
import { prepareGlobalLegacyLibraryEvidence as prepare } from './legacy-library-global-evidence';

const origin = 'https://fixture.example.invalid';
const url = (n: number) => origin + '/storage/v1/object/public/roleplay-audio/base/fixture/' + n + '.mp3';
const ref = (n: number) => 'private-base/123e4567-e89b-42d3-a456-426614174000/' + n + '.mp3';
const request = (n: number) => '123e4567-e89b-42d3-a456-' + String(n+1).padStart(12,'0');
type Evidence = Parameters<typeof prepare>[3][number];
const evidence = (n: number): Evidence => ({
  sourceUrl: url(n), destinationReference: ref(n), mime: 'audio/mpeg', sizeBytes: 16,
  sha256: 'a'.repeat(64), requestId: request(n), expectedVersion: 2,
  latest: { requestId: request(n), version: 2, outcome: 'MATCHED', observedSize: 16, observedDigest: 'a'.repeat(64) },
});
const scenario = (order: number, n: number) => ({
  order, title: 'Synthetic ' + n, baseAudioUrl: url(n), durationLimitSec: 30,
  scriptPrompt: 'Fixture', expectedKeys: ['fixture'],
});
const snapshots = () => [
  { sessionId: 'session-a', scenarios: [scenario(0,0),scenario(1,1)] },
  { sessionId: 'session-b', scenarios: [scenario(0,0),scenario(1,2)] },
  { sessionId: 'session-c', scenarios: [scenario(0,0),scenario(1,1)] },
];
type Snapshot = Parameters<typeof prepare>[1][number];
const inventory = (items: readonly Snapshot[]) => items.map(s => ({
  sessionId: s.sessionId, fingerprint: getRoleplaySnapshotHash([...s.scenarios]),
}));
const run = (items: readonly Snapshot[] = snapshots(), rows = [evidence(0),evidence(1),evidence(2)],
  expected = inventory(items), catalog = expected.map(s=>s.fingerprint), metadata: string[] = [], occupied: string[] = []) =>
  prepare(origin,items,expected,rows,catalog,metadata,occupied);

describe('global legacy library cohort evidence', () => {
  it('preserves shared audio across distinct snapshots and all duplicate session identities', () => {
    const items = snapshots();
    const result = run([...items].reverse());
    expect(result.status).toBe('PREPARED');
    if (result.status !== 'PREPARED') throw new Error('Expected fixture plan');
    expect(result.sessions.map(s=>s.sessionId)).toEqual(['session-a','session-b','session-c']);
    expect(result.sessions.map(s=>s.plan.bindings[0].destinationReference)).toEqual([ref(0),ref(0),ref(0)]);
    expect(result.sessions[0].plan.replacement).toBe(result.sessions[2].plan.replacement);
    expect(result.identities).toHaveLength(2);
    expect(result.distinctObjects).toBe(3);
    expect(result.activationAuthorized).toBe(false);
    expect(Object.isFrozen(result.sessions)).toBe(true);
    expect(Object.isFrozen(result.sessions[0])).toBe(true);
    expect(run(items,[evidence(2),evidence(0),evidence(1)])).toEqual(result);
  });
  it('rejects omitted, substituted or duplicated session IDs', () => {
    const items = snapshots();
    const expected = inventory(items);
    expect(run(items.slice(0,2),undefined,expected).status).toBe('INVALID_INPUT');
    expect(run([items[0],items[1],{ ...items[2],sessionId:'other' }],undefined,expected).status).toBe('INCOMPLETE_SCOPE');
    expect(run([items[0],items[1],items[0]],undefined,expected).status).toBe('INVALID_INPUT');
  });
  it('rejects snapshot drift despite valid object observations', () => {
    const items = snapshots();
    const expected = inventory(items);
    items[0].scenarios[0].title = 'Changed title';
    expect(run(items,undefined,expected).status).toBe('STALE_SNAPSHOT');
  });
  it('requires exact coverage by a single global source inventory', () => {
    expect(run(undefined,[evidence(0),evidence(1)]).status).toBe('INCOMPLETE_SCOPE');
    expect(run(undefined,[evidence(0),evidence(1),evidence(2),evidence(3)]).status).toBe('INCOMPLETE_SCOPE');
    expect(run(undefined,[evidence(0),evidence(1),evidence(2),evidence(0)]).status).toBe('CONFLICT');
  });
  it('rejects destination convergence and request reuse across separate sessions', () => {
    expect(run(undefined,[evidence(0),evidence(1),{...evidence(2),destinationReference:ref(1)}]).status).toBe('CONFLICT');
    expect(run(undefined,[evidence(0),evidence(1),{...evidence(2),requestId:request(1)}]).status).toBe('CONFLICT');
  });
  it('rejects a private object already occupied by a different existing consumer', () => {
    expect(run(undefined,undefined,undefined,undefined,[],[ref(2)]).status).toBe('CONFLICT');
    expect(run(undefined,undefined,undefined,undefined,[],['invalid']).status).toBe('INVALID_INPUT');
  });
  it('rejects stale evidence and detached replacement metadata', () => {
    const row = evidence(2);
    expect(run(undefined,[evidence(0),evidence(1),{...row,latest:{...row.latest,version:3}}]).status).toBe('UNVERIFIED');
    const next = getRoleplaySnapshotHash(snapshots()[1].scenarios.map(s=>({...s,baseAudioUrl:s.order===0?ref(0):ref(2)})));
    expect(run(undefined,undefined,undefined,undefined,[next]).status).toBe('CONFLICT');
  });
});
