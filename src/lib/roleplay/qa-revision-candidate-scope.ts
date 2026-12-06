import 'server-only';
import type { Prisma } from '@prisma/client';

type Tx = Pick<Prisma.TransactionClient,'$queryRaw'>;
type Duty = 'request' | 'approve';
type ScopeRow = {actorId:string;candidateId:number;sessionId:string;duty:string};

/**
 * Experimental scope read. actorId must come from authenticated server identity,
 * never from a proposal. The current global duty AND explicit candidate grant
 * are required. Read authorization is not a lock or permission to persist.
 */
export async function inspectQaCorrectionCandidateScope(
  tx:Tx,actorId:string,duty:Duty,sessionId:string,candidateId:number,
) {
  const denied={authorized:false as const,reason:'candidate-scope-unavailable' as const};
  if (typeof actorId!=='string' || !actorId.trim() || actorId!==actorId.trim() ||
      actorId.length>256 || (duty!=='request' && duty!=='approve') ||
      typeof sessionId!=='string' || !sessionId.trim() ||
      !Number.isSafeInteger(candidateId) || candidateId<1 || candidateId>2147483647) return denied;
  const rows=await tx.$queryRaw<ScopeRow[]>`
    SELECT g.actor_id AS "actorId",g.candidate_id AS "candidateId",s.id AS "sessionId",g.duty
    FROM public.roleplay_qa_candidate_permissions g
    JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=g.actor_id AND p.duty=g.duty AND g.grant_epoch=p.grant_epoch
    JOIN public.rbac_users u ON u.id=g.actor_id
    JOIN public.recruitment_candidates c ON c.id=g.candidate_id
    JOIN public.roleplay_sessions s ON s.recruitment_candidate_id=c.id
    WHERE g.actor_id=${actorId} AND g.duty=${duty}
      AND s.id=${sessionId} AND c.id=${candidateId} AND u.role::text='ADMIN'
      AND NOT pg_catalog.row_security_active('public.roleplay_qa_candidate_permissions'::regclass)
      AND NOT pg_catalog.row_security_active('public.roleplay_qa_actor_permissions'::regclass)
      AND NOT pg_catalog.row_security_active('public.rbac_users'::regclass)
      AND NOT pg_catalog.row_security_active('public.recruitment_candidates'::regclass)
      AND NOT pg_catalog.row_security_active('public.roleplay_sessions'::regclass)
  `;
  if (rows.length!==1 || rows[0].actorId!==actorId || rows[0].candidateId!==candidateId ||
      rows[0].sessionId!==sessionId || rows[0].duty!==duty) return denied;
  return {authorized:true as const,activationAuthorized:false as const};
}
