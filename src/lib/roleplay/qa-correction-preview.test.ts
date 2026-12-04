import { describe, expect, it } from 'vitest';
import { previewRoleplayQaCorrection } from './qa-correction-preview';

const dims = (value: number) => ({ protocol: value, interpretation: value, language: value, service: value, technical: value });
const original = {
  sessionId: 'session-one', qaScoreId: 7, status: 'EVALUATED', productionLogId: null,
  dimensions: dims(8), totalScore: 80, criticalError: false,
};
const proposal = {
  expectedSessionId: 'session-one', expectedQaScoreId: 7, expectedRevision: 0,
  dimensions: dims(9), criticalError: false, reason: 'Correction after independent review.',
};
const context = {
  currentRevision: 0, ownershipVerified: true, laterAttemptExists: false,
  sequentialOrGroup: false, openingRequired: false,
};

describe('experimental QA correction preview', () => {
  it('previews a same-verdict correction without authorizing any writes', () => {
    expect(previewRoleplayQaCorrection(original, proposal, context)).toMatchObject({
      allowed: true, before: { totalScore: 80, passed: true },
      after: { totalScore: 90, passed: true },
      requiresReconciliation: true, activationAuthorized: false,
    });
    expect(original.totalScore).toBe(80);
  });

  it.each([
    { expectedSessionId: 'another-session' }, { expectedQaScoreId: 8 },
  ])('rejects foreign identity %j', patch => {
    expect(previewRoleplayQaCorrection(original, { ...proposal, ...patch }, context))
      .toEqual({ allowed: false, reason: 'invalid-identity' });
  });

  it.each([{ expectedRevision: 1 }, { expectedRevision: -1 }, { expectedRevision: 0.5 }])(
    'rejects stale or invalid revision %j', patch => {
      expect(previewRoleplayQaCorrection(original, { ...proposal, ...patch }, context))
        .toEqual({ allowed: false, reason: 'stale-revision' });
    },
  );

  it.each([
    { ownershipVerified: false }, { laterAttemptExists: true }, { sequentialOrGroup: true },
    { openingRequired: true }, { openingRequired: null },
  ])('fails closed for unsupported context %j', patch => {
    expect(previewRoleplayQaCorrection(original, proposal, { ...context, ...patch }))
      .toEqual({ allowed: false, reason: 'unverified-context' });
  });

  it.each([{ status: 'FAILED' }, { status: 'SUBMITTED' }, { productionLogId: 8 }])(
    'rejects incompatible original %j', patch => {
      expect(previewRoleplayQaCorrection({ ...original, ...patch }, proposal, context))
        .toEqual({ allowed: false, reason: 'unsupported-session' });
    },
  );

  it.each([{ totalScore: 81 }, { dimensions: dims(80) }, { dimensions: dims(8.001) }])(
    'does not infer a valid historical score from inconsistent evidence %j', patch => {
      expect(previewRoleplayQaCorrection({ ...original, ...patch }, proposal, context))
        .toEqual({ allowed: false, reason: 'invalid-original' });
    },
  );

  it.each([
    { reason: 'short' }, { reason: 'x'.repeat(1001) }, { dimensions: dims(11) },
    { dimensions: dims(9.001) }, { dimensions: dims(Number.NaN) },
  ])('rejects invalid corrections %j', patch => {
    expect(previewRoleplayQaCorrection(original, { ...proposal, ...patch }, context))
      .toEqual({ allowed: false, reason: 'invalid-proposal' });
  });

  it('blocks unchanged scoring and both directions of pass/fail changes', () => {
    expect(previewRoleplayQaCorrection(original, { ...proposal, dimensions: dims(8) }, context))
      .toEqual({ allowed: false, reason: 'unchanged' });
    expect(previewRoleplayQaCorrection(original, { ...proposal, dimensions: dims(6) }, context))
      .toEqual({ allowed: false, reason: 'verdict-change' });
    expect(previewRoleplayQaCorrection({ ...original, dimensions: dims(6), totalScore: 60 }, proposal, context))
      .toEqual({ allowed: false, reason: 'verdict-change' });
    expect(previewRoleplayQaCorrection(original, { ...proposal, criticalError: true }, context))
      .toEqual({ allowed: false, reason: 'verdict-change' });
  });

  it('rejects historical evidence when exact rounding would change its recorded verdict', () => {
    const dimensions = {...dims(7),protocol:3.57,interpretation:10};
    expect(previewRoleplayQaCorrection(
      {...original,dimensions,totalScore:69.99},
      {...proposal,dimensions:dims(6)},context,
    )).toEqual({allowed:false,reason:'formula-disagreement'});
  });

  it('rejects a proposed correction whose two formulas disagree', () => {
    const dimensions = {...dims(7),protocol:3.57,interpretation:10};
    expect(previewRoleplayQaCorrection(original,{...proposal,dimensions},context))
      .toEqual({allowed:false,reason:'formula-disagreement'});
  });

  it('exposes the exact scoring version only for compatible previews', () => {
    expect(previewRoleplayQaCorrection(original,proposal,context))
      .toMatchObject({allowed:true,formulaVersion:'roleplay-decimal-v2',activationAuthorized:false});
  });

  it('permits preview of a failed-to-failed score change without authorizing writes', () => {
    expect(previewRoleplayQaCorrection(
      { ...original, dimensions: dims(6), totalScore: 60 },
      { ...proposal, dimensions: dims(6.5) }, context,
    )).toMatchObject({ allowed: true, before: { passed: false }, after: { totalScore: 65, passed: false }, activationAuthorized: false });
  });
});
