// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { classifyCandidateMigrationHistory, combineCandidateMigrationEvidence } from './roleplay-candidate-migration-history';
import type { CandidateHistoryVerdict } from './roleplay-candidate-migration-history';
import type { CandidateIndexVerdict } from './roleplay-candidate-index-evidence';

describe('candidate migration history evidence', () => {
  it('requires a single finished matching row', () => {
    expect(classifyCandidateMigrationHistory({ total: 0, finished_match: 0 })).toBe('no-record');
    expect(classifyCandidateMigrationHistory({ total: 1, finished_match: 1 })).toBe('finished-match');
    expect(classifyCandidateMigrationHistory({ total: 1, finished_match: 0 })).toBe('incomplete');
    expect(classifyCandidateMigrationHistory({ total: 2, finished_match: 1 })).toBe('incomplete');
    expect(classifyCandidateMigrationHistory({ total: 2, finished_match: 2 })).toBe('incomplete');
  });

  it('rejects malformed aggregate evidence', () => {
    expect(classifyCandidateMigrationHistory(undefined)).toBe('unresolved');
    for (const evidence of [
      { total: 0, finished_match: 1 }, { total: -1, finished_match: 0 },
      { total: 1, finished_match: -1 }, { total: 1.5, finished_match: 1 },
      { total: Number.NaN, finished_match: 0 },
    ]) expect(classifyCandidateMigrationHistory(evidence)).toBe('unresolved');
  });

  it('never treats a single source of evidence as corroboration', () => {
    const histories: CandidateHistoryVerdict[] = ['table-absent', 'no-record', 'finished-match', 'incomplete', 'unresolved'];
    const indexes: CandidateIndexVerdict[] = ['absent', 'shape-match', 'mismatch', 'unresolved'];
    for (const history of histories) for (const index of indexes) {
      expect(combineCandidateMigrationEvidence(history, index)).toBe(
        history === 'finished-match' && index === 'shape-match' ? 'corroborating-evidence' : 'unresolved',
      );
    }
  });
});
