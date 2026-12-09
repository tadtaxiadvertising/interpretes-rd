// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { classifyCandidateIndexEvidence, type CandidateIndexEvidence } from './roleplay-candidate-index-evidence';

const predicate = 'independently reviewed predicate';
const correct: CandidateIndexEvidence = {
  table_present: true, object_present: true, shape_matches: true, predicate,
};

describe('candidate active-session index evidence', () => {
  it('distinguishes missing table, missing object and matching shape', () => {
    expect(classifyCandidateIndexEvidence(undefined, predicate)).toBe('unresolved');
    expect(classifyCandidateIndexEvidence({ ...correct, table_present: false }, predicate)).toBe('unresolved');
    expect(classifyCandidateIndexEvidence({ ...correct, object_present: false, shape_matches: null, predicate: null }, predicate)).toBe('absent');
    expect(classifyCandidateIndexEvidence(correct, predicate)).toBe('shape-match');
  });

  it('never accepts structural or predicate mismatch', () => {
    expect(classifyCandidateIndexEvidence({ ...correct, shape_matches: false }, predicate)).toBe('mismatch');
    expect(classifyCandidateIndexEvidence({ ...correct, shape_matches: null }, predicate)).toBe('mismatch');
    expect(classifyCandidateIndexEvidence({ ...correct, predicate: null }, predicate)).toBe('mismatch');
    expect(classifyCandidateIndexEvidence({ ...correct, predicate: 'other' }, predicate)).toBe('mismatch');
    expect(classifyCandidateIndexEvidence(correct, '   ')).toBe('unresolved');
  });
});
