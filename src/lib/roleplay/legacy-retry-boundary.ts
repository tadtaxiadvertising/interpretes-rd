import 'server-only';
import type { Prisma } from '@prisma/client';

type Tx=Pick<Prisma.TransactionClient,'$queryRaw'>;
type RetryRow={
  status:string;groupActor:string|null;groupKey:string|null;
  groupActorColumn:boolean;groupKeyColumn:boolean;sequentialColumn:boolean;
  registryPresent:boolean;openingRequired:string|null;
};
export type LegacyRetryDecision={allowed:false}|{allowed:true;requiresOpening:boolean};

/** Do not copy a group or sequential exercise into an untracked legacy
 * session. Read optional staged fields via JSON so legacy installations
 * need no schema migration. A present-but-incomplete schema fails closed.
 * Caller must hold the transaction through the retry transition and insert.
 * This is a compatibility guard, not a sequential retry implementation. */
export async function inspectLegacyRetryBoundary(
  tx:Tx,sessionId:string,candidateId:number,expectedStatus:string,
  references:readonly (string|null|undefined)[],openingEnabled:boolean,
):Promise<LegacyRetryDecision>{
  if(references.some(ref=>typeof ref==='string'&&ref.startsWith('private-base/bulk-'))) return {allowed:false};
  const rows=await tx.$queryRaw<RetryRow[]>`
    SELECT s.status::text AS status,
      to_jsonb(s)->>'group_actor_user_id' AS "groupActor",
      to_jsonb(s)->>'group_request_key' AS "groupKey",
      to_jsonb(s)?'group_actor_user_id' AS "groupActorColumn",
      to_jsonb(s)?'group_request_key' AS "groupKeyColumn",
      to_jsonb(s)?'sequential_owner_key' AS "sequentialColumn",
      to_regclass('public.roleplay_project_assignments') IS NOT NULL AS "registryPresent",
      to_jsonb(s)->>'requires_bilingual_opening' AS "openingRequired"
    FROM public.roleplay_sessions s
    WHERE s.id=${sessionId} AND s.recruitment_candidate_id=${candidateId}
    FOR UPDATE OF s
  `;
  const row=rows[0];
  if(rows.length!==1||!row||row.status!==expectedStatus||
    row.groupActorColumn!==row.groupKeyColumn||row.groupActor!==null||row.groupKey!==null||
    row.sequentialColumn!==row.registryPresent) return {allowed:false};
  if(row.registryPresent){
    const links=await tx.$queryRaw<{linked:number}[]>`
      SELECT 1 AS linked FROM public.roleplay_project_assignments
      WHERE session_id=${sessionId} LIMIT 1
    `;
    if(links.length!==0) return {allowed:false};
  }
  if(row.openingRequired!==null&&row.openingRequired!=='true'&&row.openingRequired!=='false') return {allowed:false};
  if((row.openingRequired==='true'&&!openingEnabled)||(row.openingRequired===null&&openingEnabled)) return {allowed:false};
  return {allowed:true,requiresOpening:row.openingRequired==='true'};
}
