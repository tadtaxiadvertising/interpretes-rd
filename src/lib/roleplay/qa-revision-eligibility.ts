import 'server-only';
import type { Prisma } from '@prisma/client';
import { readAndPrepareRoleplayQaRevision } from './qa-revision-read';

type Tx = Pick<Prisma.TransactionClient, '$queryRaw'>;
type Db = Pick<import('@prisma/client').PrismaClient, '$transaction'>;
type Proposal = Parameters<typeof readAndPrepareRoleplayQaRevision>[3];
type Actors = Parameters<typeof readAndPrepareRoleplayQaRevision>[5];
type EligibilityRow = {
  sessionId:string;
  openingRequired:string|null;
  laterAttempt:boolean;
  bulkReference:boolean;
  groupActorColumn:boolean;
  groupKeyColumn:boolean;
  groupLedgerPresent:boolean;
  groupActor:string|null;
  groupKey:string|null;
  sequentialColumn:boolean;
  sequentialOwner:string|null;
  registryPresent:boolean;
};

/**
 * Only assesses the persisted context of an individual candidate session.
 * Call inside the same repeatable-read snapshot as preparation. This is
 * not a write lock, administrator authentication, or rollout authorization.
 */
export async function inspectQaRevisionEligibility(tx:Tx,sessionId:string,candidateId:number) {
  const denied={eligible:false as const};
  if (!sessionId.trim() || !Number.isSafeInteger(candidateId) || candidateId<1 || candidateId>2147483647) return denied;
  const rows=await tx.$queryRaw<EligibilityRow[]>`
    SELECT s.id AS "sessionId",
      to_jsonb(s)->>'requires_bilingual_opening' AS "openingRequired",
      EXISTS (
        SELECT 1 FROM public.roleplay_sessions newer
        WHERE newer.recruitment_candidate_id=s.recruitment_candidate_id
          AND newer.id<>s.id
          AND (newer.created_at IS NULL OR newer.created_at>=s.created_at)
      ) AS "laterAttempt",
      (COALESCE(s.base_audio_url,'') LIKE '%private-base/bulk-%'
        OR COALESCE(s.base_audio_path,'') LIKE '%private-base/bulk-%'
        OR EXISTS (SELECT 1 FROM public.roleplay_scenarios sc WHERE sc.session_id=s.id
          AND COALESCE(sc.base_audio_url,'') LIKE '%private-base/bulk-%')) AS "bulkReference",
      to_jsonb(s)?'group_actor_user_id' AS "groupActorColumn",
      to_jsonb(s)?'group_request_key' AS "groupKeyColumn",
      to_regclass('public.roleplay_group_creation_requests') IS NOT NULL AS "groupLedgerPresent",
      to_jsonb(s)->>'group_actor_user_id' AS "groupActor",
      to_jsonb(s)->>'group_request_key' AS "groupKey",
      to_jsonb(s)?'sequential_owner_key' AS "sequentialColumn",
      to_jsonb(s)->>'sequential_owner_key' AS "sequentialOwner",
      to_regclass('public.roleplay_project_assignments') IS NOT NULL AS "registryPresent"
    FROM public.roleplay_sessions s
    WHERE s.id=${sessionId} AND s.recruitment_candidate_id=${candidateId}
      AND s.status::text='EVALUATED' AND s.created_at IS NOT NULL
      AND NOT pg_catalog.row_security_active('public.roleplay_sessions'::regclass)
      AND NOT pg_catalog.row_security_active('public.roleplay_scenarios'::regclass)
  `;
  if (rows.length!==1) return denied;
  const row=rows[0];
  if (row.sessionId!==sessionId || row.openingRequired!=='false' ||
      row.laterAttempt!==false || row.bulkReference!==false ||
      typeof row.groupActorColumn!=='boolean' || typeof row.groupKeyColumn!=='boolean' ||
      typeof row.groupLedgerPresent!=='boolean' ||
      row.groupActorColumn!==row.groupKeyColumn || row.groupActorColumn!==row.groupLedgerPresent ||
      row.groupActor!==null || row.groupKey!==null ||
      typeof row.sequentialColumn!=='boolean' || typeof row.registryPresent!=='boolean' ||
      row.sequentialColumn!==row.registryPresent || row.sequentialOwner!==null) return denied;
  if (row.registryPresent) {
    const visibility=await tx.$queryRaw<{visible:boolean;linked:boolean}[]>`
      SELECT NOT pg_catalog.row_security_active('public.roleplay_project_assignments'::regclass) AS visible,
        EXISTS (SELECT 1 FROM public.roleplay_project_assignments WHERE session_id=${sessionId}) AS linked
    `;
    if (visibility.length!==1 || visibility[0].visible!==true || visibility[0].linked!==false) return denied;
  }
  return {eligible:true as const,context:{
    ownershipVerified:true as const,laterAttemptExists:false as const,
    sequentialOrGroup:false as const,openingRequired:false as const,
  }};
}

/** Internal preview only. Caller must authenticate both actors independently.
 * Scope comes from server authorization, never from the proposal.
 * A repeatable-read transaction keeps eligibility and history on one snapshot;
 * a future writer must revalidate under recipient locks before persistence.
 */
export async function prepareScopedQaRevisionPreview(
  db:Db,sessionId:string,candidateId:number,proposal:Proposal,actors:Actors,
) {
  if (proposal.expectedSessionId!==sessionId) return {prepared:false as const,reason:'invalid-identity'};
  return db.$transaction(async tx=>{
    const eligibility=await inspectQaRevisionEligibility(tx,sessionId,candidateId);
    if (!eligibility.eligible) return {prepared:false as const,reason:'unverified-context'};
    return readAndPrepareRoleplayQaRevision(tx,sessionId,candidateId,proposal,eligibility.context,actors);
  },{isolationLevel:'RepeatableRead'});
}
