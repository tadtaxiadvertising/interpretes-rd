import 'server-only';
import type { Prisma } from '@prisma/client';
import { verifyRoleplayQaRevisionEvidence } from './qa-revision-evidence';
import { MAX_QA_REVISIONS, prepareRoleplayQaRevision, prepareRoleplayQaCorrectionRequest } from './qa-revision-prepare';

type Tx = Pick<Prisma.TransactionClient, '$queryRaw'>;
type Original = Parameters<typeof verifyRoleplayQaRevisionEvidence>[0];
type Revision = Parameters<typeof verifyRoleplayQaRevisionEvidence>[1][number];
type Score = Original['score'];
type ReadRow = {
  sessionId: string;
  qaScoreId: number;
  status: string;
  productionLogId: number | null;
  evaluatorId: string | null;
  evaluatedAt: Date | null;
  frozen: boolean;
  dimensions: (number | null)[];
  criticalError: boolean | null;
  total: number | null;
  revisionCount: string;
  lastRevision: number;
  revisions: Revision[];
};
const MAX_REVISIONS = MAX_QA_REVISIONS;

/**
 * Experimental read only. Caller must authenticate the administrator and
 * independently establish candidate scope and effective database privileges.
 * All values and the independent aggregate come from ONE statement snapshot.
 * A missing staged schema or database error propagates; never fall back to
 * the original score or use this result for active recruitment decisions.
 */
async function readVerifiedSnapshot(tx: Tx, sessionId: string, candidateId: number) {
  const unavailable = { verified: false as const, reason: 'unavailable-history' as const };
  if (!sessionId.trim() || !Number.isSafeInteger(candidateId) || candidateId < 1) return unavailable;

  const rows = await tx.$queryRaw<ReadRow[]>`
    SELECT s.id AS "sessionId", q.id AS "qaScoreId", s.status::text AS status,
      q.production_log_id AS "productionLogId", s.evaluator_id AS "evaluatorId",
      s.evaluated_at AS "evaluatedAt", q.roleplay_revision_frozen AS frozen,
      ARRAY[(q.protocol_score*100)::integer,(q.interpretation_score*100)::integer,
        (q.language_score*100)::integer,(q.service_score*100)::integer,
        (q.technical_score*100)::integer] AS dimensions,
      q.critical_error AS "criticalError", (q.total_score*100)::integer AS total,
      stats.count::text AS "revisionCount", stats.last AS "lastRevision",
      history.revisions
    FROM public.roleplay_sessions s
    JOIN public.qa_scores q ON q.id=s.qa_score_id
    CROSS JOIN LATERAL (
      SELECT count(*) AS count, COALESCE(max(revision),0) AS last
      FROM public.roleplay_qa_revisions WHERE session_id=s.id
    ) stats
    CROSS JOIN LATERAL (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'sessionId',r.session_id,'originalQaId',r.original_qa_id,
        'revision',r.revision,'requestId',r.request_id::text,
        'requestedBy',r.requested_by,'approvedBy',r.approved_by,
        'reason',r.reason,'formulaVersion',r.formula_version,
        'before',jsonb_build_object('dimensions',r.before_dimensions,'criticalError',r.before_critical,'total',r.before_total),
        'after',jsonb_build_object('dimensions',r.after_dimensions,'criticalError',r.after_critical,'total',r.after_total)
      ) ORDER BY r.revision),'[]'::jsonb) AS revisions
      FROM (
        SELECT * FROM public.roleplay_qa_revisions
        WHERE session_id=s.id ORDER BY revision LIMIT ${MAX_REVISIONS + 1}
      ) r
    ) history
    WHERE s.id=${sessionId} AND s.recruitment_candidate_id=${candidateId}
      AND NOT pg_catalog.row_security_active('public.roleplay_sessions'::regclass)
      AND NOT pg_catalog.row_security_active('public.qa_scores'::regclass)
      AND NOT pg_catalog.row_security_active('public.roleplay_qa_revisions'::regclass)
  `;
  if (rows.length !== 1) return unavailable;
  const row = rows[0];
  if (row.sessionId !== sessionId || !Array.isArray(row.revisions) ||
      row.revisions.length > MAX_REVISIONS ||
      row.revisionCount !== String(row.revisions.length) ||
      row.lastRevision !== row.revisions.length) return unavailable;
  if (!Array.isArray(row.dimensions) || row.dimensions.length !== 5 ||
      row.dimensions.some(value => typeof value !== 'number' || !Number.isSafeInteger(value)) ||
      typeof row.criticalError !== 'boolean' || typeof row.total !== 'number') return unavailable;
  // Explicitly construct the score, rather than coercing nullable DB values.
  const score: Score = {
    dimensions: row.dimensions.filter((value): value is number => typeof value === 'number'),
    criticalError: row.criticalError,
    total: row.total,
  };
  const original: Original = {
    sessionId: row.sessionId, qaScoreId: row.qaScoreId, status: row.status,
    productionLogId: row.productionLogId, evaluatorId: row.evaluatorId,
    evaluatedAt: row.evaluatedAt, frozen: row.frozen, score,
  };
  const evidence = verifyRoleplayQaRevisionEvidence(original, row.revisions);
  if (!evidence.verified) return evidence;
  return {verified:true as const, evidence, original, revisions:row.revisions};
}

/** Preserve the existing evidence-only response; no raw history is exposed. */
export async function readRoleplayQaRevisionEvidence(tx: Tx, sessionId: string, candidateId: number) {
  const snapshot = await readVerifiedSnapshot(tx,sessionId,candidateId);
  return snapshot.verified ? snapshot.evidence : snapshot;
}

/**
 * Experimental server-only composition, not a public route or write service.
 * Scope, context and actors must be independently authenticated/derived on
 * the server. The proposal alone may come from a validated request.
 * A one-statement read proves consistency at read time, not future eligibility.
 * Never persist the draft without fresh checks and appropriate recipient locks.
 */
export async function readAndPrepareRoleplayQaRevision(
  tx: Tx, sessionId: string, candidateId: number,
  proposal: Parameters<typeof prepareRoleplayQaRevision>[2],
  context: Parameters<typeof prepareRoleplayQaRevision>[3],
  actors: Parameters<typeof prepareRoleplayQaRevision>[4],
) {
  // Do not query a different session based on client-supplied identifiers.
  if (proposal.expectedSessionId !== sessionId) return {prepared:false as const,reason:'invalid-identity'};
  const snapshot = await readVerifiedSnapshot(tx,sessionId,candidateId);
  if (!snapshot.verified) return {prepared:false as const,reason:snapshot.reason};
  return prepareRoleplayQaRevision(snapshot.original,snapshot.revisions,proposal,context,actors);
}


/** Read an unsigned request draft; never manufacture an approver. */
export async function readAndPrepareRoleplayQaCorrectionRequest(
  tx:Tx,sessionId:string,candidateId:number,
  proposal:Parameters<typeof prepareRoleplayQaCorrectionRequest>[2],
  context:Parameters<typeof prepareRoleplayQaCorrectionRequest>[3],
  requestedBy:string,
) {
  if (proposal.expectedSessionId!==sessionId) return {prepared:false as const,reason:'invalid-identity'};
  const snapshot=await readVerifiedSnapshot(tx,sessionId,candidateId);
  if (!snapshot.verified) return {prepared:false as const,reason:snapshot.reason};
  return prepareRoleplayQaCorrectionRequest(snapshot.original,snapshot.revisions,proposal,context,requestedBy);
}
