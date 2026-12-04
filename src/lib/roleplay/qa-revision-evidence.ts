import { calculateRoleplayScore, type RoleplayScoreInput } from './scoring';
import { calculateDecimalRoleplayScore, roleplayDimensionCents, ROLEPLAY_DECIMAL_FORMULA_VERSION } from './decimal-scoring';

/**
 * Experimental pure evidence verifier. Not an authorization boundary or
 * production grade reader. A future server adapter must provide complete
 * rows from one consistent snapshot, with ownership independently verified.
 * Never use a candidate summary or browser-supplied history as evidence.
 */
type StoredScore = {
  dimensions: readonly number[]; // integer hundredths, canonical dimension order
  criticalError: boolean;
  total: number; // integer hundredths of 0..100
};
type Original = {
  sessionId: string;
  qaScoreId: number;
  status: string;
  productionLogId: number | null;
  evaluatorId: string | null;
  evaluatedAt: Date | null;
  frozen: boolean;
  score: StoredScore;
};
type Revision = {
  sessionId: string;
  originalQaId: number;
  revision: number;
  requestId: string;
  requestedBy: string;
  approvedBy: string;
  reason: string;
  formulaVersion: string;
  before: StoredScore;
  after: StoredScore;
};

function verifyScore(score: StoredScore) {
  if (typeof score.criticalError !== 'boolean' || score.dimensions.length !== 5 ||
      !Number.isSafeInteger(score.total)) return null;
  if (!score.dimensions.every(value => Number.isSafeInteger(value) && value >= 0 && value <= 1000)) return null;
  const [protocol, interpretation, language, service, technical] =
    score.dimensions.map(value => roleplayDimensionCents(value / 100) / 100);
  const input: RoleplayScoreInput = { protocol, interpretation, language, service, technical };
  const legacy = calculateRoleplayScore({...input,criticalError:score.criticalError});
  const exact = calculateDecimalRoleplayScore({...input,criticalError:score.criticalError});
  // This phase accepts only agreement, even on historical snapshots.
  if (legacy.totalScore !== exact.totalScore || score.total !== Math.round(exact.totalScore * 100)) return null;
  return exact;
}

function sameScore(a: StoredScore, b: StoredScore) {
  return a.criticalError === b.criticalError && a.total === b.total &&
    a.dimensions.length === b.dimensions.length &&
    a.dimensions.every((value,i) => value === b.dimensions[i]);
}

export function verifyRoleplayQaRevisionEvidence(original: Original, revisions: readonly Revision[]) {
  const unknown = (reason: 'invalid-original' | 'incomplete-history' | 'invalid-revision' | 'verdict-change') =>
    ({verified:false as const,reason});
  if (!original.sessionId.trim() || !Number.isSafeInteger(original.qaScoreId) || original.qaScoreId < 1 ||
      original.status !== 'EVALUATED' || original.productionLogId !== null ||
      !original.evaluatorId?.trim() || !(original.evaluatedAt instanceof Date) ||
      !Number.isFinite(original.evaluatedAt.getTime())) return unknown('invalid-original');
  const baseline = verifyScore(original.score);
  if (!baseline) return unknown('invalid-original');
  // A freeze without history (or history without freeze) is not evidence.
  if (typeof original.frozen !== 'boolean' || original.frozen !== (revisions.length > 0)) return unknown('incomplete-history');
  let previous = original.score;
  let effective = baseline;
  const requestIds = new Set<string>();
  for (const [index, row] of revisions.entries()) {
    const requestId = row.requestId.toLowerCase();
    if (row.sessionId !== original.sessionId || row.originalQaId !== original.qaScoreId ||
        row.revision !== index + 1 || row.formulaVersion !== ROLEPLAY_DECIMAL_FORMULA_VERSION ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId) ||
        requestIds.has(requestId) || !row.requestedBy.trim() || !row.approvedBy.trim() ||
        row.requestedBy.trim().length > 256 || row.approvedBy.trim().length > 256 ||
        row.requestedBy.trim() === row.approvedBy.trim() ||
        row.reason.trim().length < 10 || row.reason.trim().length > 1000 ||
        !sameScore(previous,row.before) || sameScore(row.before,row.after)) return unknown('invalid-revision');
    const next = verifyScore(row.after);
    if (!next) return unknown('invalid-revision');
    if (next.passed !== baseline.passed) return unknown('verdict-change');
    requestIds.add(requestId);
    previous = row.after;
    effective = next;
  }
  return {
    verified:true as const,
    revision:revisions.length,
    original:baseline,
    effective,
    activationAuthorized:false as const,
  };
}
