import 'server-only';
import type { Prisma } from '@prisma/client';

type Tx=Pick<Prisma.TransactionClient,'$queryRaw'>;

/** Same transaction-scoped key as the administrative candidate assignment
 * path. Call before session/QA locks; never hold across audio/network work.
 * This serializes cooperating writers only, not every possible DB writer.
 */
export async function lockCandidateRoleplayRecipient(tx:Tx,candidateId:number) {
  if (!Number.isSafeInteger(candidateId)||candidateId<1||candidateId>2147483647) return false;
  const rows=await tx.$queryRaw<{locked:number}[]>`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`roleplay:candidate:${candidateId}`}, 0))) AS acquired_lock`;
  return rows.length===1&&rows[0].locked===1;
}

/** Fresh READ COMMITTED statement after recipient and source-session locks.
 * Reject tied/unknown creation times instead of guessing the latest source.
 * Cancelled and expired attempts do not participate in legacy resume.
 */
export async function isCurrentCandidateRetrySource(tx:Tx,sessionId:string,candidateId:number) {
  const rows=await tx.$queryRaw<{current:number}[]>`
    SELECT 1 AS current
    FROM public.roleplay_sessions s
    WHERE s.id=${sessionId} AND s.recruitment_candidate_id=${candidateId}
      AND s.status::text IN ('EVALUATED','FAILED') AND s.created_at IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.roleplay_sessions newer
        WHERE newer.recruitment_candidate_id=s.recruitment_candidate_id
          AND newer.id<>s.id AND newer.status::text NOT IN ('CANCELLED','EXPIRED')
          AND (newer.created_at IS NULL OR newer.created_at>=s.created_at)
      )
      AND NOT pg_catalog.row_security_active('public.roleplay_sessions'::regclass)
  `;
  return rows.length===1&&rows[0].current===1;
}
