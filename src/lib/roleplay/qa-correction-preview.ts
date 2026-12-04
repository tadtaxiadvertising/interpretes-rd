import { calculateRoleplayScore, ROLEPLAY_DIMENSIONS, type RoleplayScoreInput } from './scoring';
import { calculateDecimalRoleplayScore, roleplayDimensionCents, ROLEPLAY_DECIMAL_FORMULA_VERSION } from './decimal-scoring';

/**
 * Experimental correction preview only. No database, permissions, or state
 * transitions. Inputs must ultimately come from locked server-owned records.
 * A correction must create an auditable revision, never overwrite the original.
 */
type Snapshot = {
  sessionId: string;
  qaScoreId: number;
  status: string;
  productionLogId: number | null;
  dimensions: RoleplayScoreInput;
  totalScore: number;
  criticalError: boolean;
};
type Proposal = {
  expectedSessionId: string;
  expectedQaScoreId: number;
  expectedRevision: number;
  dimensions: RoleplayScoreInput;
  criticalError: boolean;
  reason: string;
};
type Context = {
  currentRevision: number;
  ownershipVerified: boolean;
  laterAttemptExists: boolean;
  sequentialOrGroup: boolean;
  openingRequired: boolean | null;
};
type BlockReason = 'invalid-identity' | 'stale-revision' | 'unverified-context' |
  'unsupported-session' | 'invalid-original' | 'invalid-proposal' | 'unchanged' | 'verdict-change' | 'formula-disagreement';

function validDimensions(input: RoleplayScoreInput) {
  try {
    ROLEPLAY_DIMENSIONS.forEach(key => roleplayDimensionCents(input[key]));
    return true;
  } catch {
    return false;
  }
}
function validRevision(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function previewRoleplayQaCorrection(original: Snapshot, proposal: Proposal, context: Context) {
  const blocked = (reason: BlockReason) => ({ allowed: false as const, reason });
  if (!original.sessionId.trim() || original.sessionId !== proposal.expectedSessionId ||
      !Number.isSafeInteger(original.qaScoreId) || original.qaScoreId < 1 ||
      original.qaScoreId !== proposal.expectedQaScoreId) return blocked('invalid-identity');
  if (!validRevision(context.currentRevision) || !validRevision(proposal.expectedRevision) ||
      context.currentRevision !== proposal.expectedRevision) return blocked('stale-revision');
  if (context.ownershipVerified !== true || context.laterAttemptExists !== false ||
      context.sequentialOrGroup !== false || context.openingRequired !== false) return blocked('unverified-context');
  // Phase one does not include staged/group/opening, or legacy PASSED/FAILED.
  if (original.status !== 'EVALUATED' || original.productionLogId !== null) return blocked('unsupported-session');
  if (!validDimensions(original.dimensions) || typeof original.criticalError !== 'boolean') return blocked('invalid-original');
  const before = calculateRoleplayScore({ ...original.dimensions, criticalError: original.criticalError });
  if (before.totalScore !== original.totalScore) return blocked('invalid-original');
  const decimalBefore = calculateDecimalRoleplayScore({ ...original.dimensions, criticalError: original.criticalError });
  // An original with a historical/decimal discrepancy needs a separately
  // approved reconciliation policy. Never reinterpret its recorded verdict.
  if (decimalBefore.totalScore !== before.totalScore) return blocked('formula-disagreement');
  const reason = proposal.reason.trim();
  if (reason.length < 10 || reason.length > 1000 ||
      !validDimensions(proposal.dimensions) || typeof proposal.criticalError !== 'boolean') return blocked('invalid-proposal');
  const after = calculateRoleplayScore({ ...proposal.dimensions, criticalError: proposal.criticalError });
  const decimalAfter = calculateDecimalRoleplayScore({ ...proposal.dimensions, criticalError: proposal.criticalError });
  if (decimalAfter.totalScore !== after.totalScore) return blocked('formula-disagreement');
  if (before.passed !== after.passed) return blocked('verdict-change');
  if (original.criticalError === proposal.criticalError &&
      ROLEPLAY_DIMENSIONS.every(key => original.dimensions[key] === proposal.dimensions[key])) return blocked('unchanged');
  return {
    allowed: true as const,
    before,
    after,
    reason,
    formulaVersion: ROLEPLAY_DECIMAL_FORMULA_VERSION,
    // A preview is deliberately not an authorization to write or advance.
    requiresReconciliation: true as const,
    activationAuthorized: false as const,
  };
}
