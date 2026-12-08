import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { prepareLibraryIdentityMigration as prepare } from './library-identity-migration-plan';

const a = 'a'.repeat(64);
const b = 'b'.repeat(64);
const c = 'c'.repeat(64);
const d = 'd'.repeat(64);
const pair = (previous: string, replacement: string) => ({ previous, replacement });

describe('review-only library migration identity bijection', () => {
  it('deduplicates shared snapshots and returns a deterministic immutable plan', () => {
    const source = pair(a, c);
    const result = prepare([pair(b, d), source, pair(a, c)], [b, a, a], [a]);
    expect(result).toEqual({ status: 'PREPARED', pairs: [pair(a, c), pair(b, d)], activationAuthorized: false });
    source.replacement = d;
    expect(result.status === 'PREPARED' && result.pairs[0].replacement).toBe(c);
    expect(Object.isFrozen(result)).toBe(true);
    if (result.status !== 'PREPARED') throw new Error('Expected synthetic plan');
    expect(Object.isFrozen(result.pairs)).toBe(true);
    expect(Object.isFrozen(result.pairs[0])).toBe(true);
  });

  it('rejects source splits and destination convergence', () => {
    expect(prepare([pair(a, c), pair(a, d)], [a], []).status).toBe('SOURCE_AMBIGUOUS');
    expect(prepare([pair(a, c), pair(b, c)], [a, b], []).status).toBe('DESTINATION_AMBIGUOUS');
  });

  it('rejects occupied destinations, including detached archive or editorial metadata', () => {
    for (const [catalog, metadata] of [[[a, c], []], [[a], [c]]]) {
      expect(prepare([pair(a, c)], catalog, metadata)).toEqual({
        status: 'DESTINATION_OCCUPIED', activationAuthorized: false,
      });
    }
    expect(prepare([pair(a, b), pair(b, a)], [a, b], []).status).toBe('DESTINATION_OCCUPIED');
    expect(prepare([pair(a, b), pair(b, c)], [a, b], []).status).toBe('DESTINATION_OCCUPIED');
  });

  it('requires an existing catalog source, not only metadata', () => {
    expect(prepare([pair(a, c)], [], [a]).status).toBe('MISSING_SOURCE');
  });

  it('rejects no-ops, noncanonical hashes, malformed inventories and empty plans', () => {
    for (const bad of ['', a.toUpperCase(), a + '\n', a.slice(1), 'x'.repeat(64)]) {
      expect(prepare([pair(bad, c)], [a], []).status).toBe('INVALID_INPUT');
      expect(prepare([pair(a, bad)], [a], []).status).toBe('INVALID_INPUT');
      expect(prepare([pair(a, c)], [a, bad], []).status).toBe('INVALID_INPUT');
      expect(prepare([pair(a, c)], [a], [bad]).status).toBe('INVALID_INPUT');
    }
    expect(prepare([pair(a, a)], [a], []).status).toBe('INVALID_INPUT');
    expect(prepare([], [a], []).status).toBe('INVALID_INPUT');
    expect(prepare(Array.from({length:100_001}, () => pair(a, c)), [a], []).status).toBe('INVALID_INPUT');
  });
});
