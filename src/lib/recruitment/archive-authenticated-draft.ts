import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { requireRole } from '@/lib/auth-rbac';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import { parseArchiveProposal } from './archive-proposal';

type Db=Pick<PrismaClient,'$transaction'>;
type ScopeRow={actorId:string;candidateId:number;operation:string;grantId:string};
type ContextRow={candidateId:number;version:number;operation:string|null;historyCount:string;
  applicationCount:string;applicationStatus:string|null;activeSession:boolean;requestUsed:boolean};
const denied={prepared:false as const,reason:'permission-unavailable' as const};
function validGrantId(value:unknown):value is string {
  // Canonical positive decimal IDs: equal-length ASCII digits sort numerically.
  // Preserve exact PostgreSQL bigint bounds without ES2020 literal syntax.
  return typeof value==='string'&&/^[1-9][0-9]{0,18}$/.test(value)&&!/[\D]/.test(value)&&
    (value.length<19||value<='9223372036854775807');
}

/** Experimental read-only composer. No route, action, persistence or activation.
 * Authentication is resolved before opening the DB transaction; the actual
 * actor and dedicated entitlement are rechecked inside the consistent snapshot.
 * A future writer must bind the exact grant and revalidate under locks.
 */
export async function prepareAuthenticatedArchiveOperation(db:Db,input:unknown) {
  const parsed=parseArchiveProposal(input);
  if(!parsed.valid)return {prepared:false as const,reason:parsed.reason};
  const proposal=parsed.proposal;
  try{
    const actor=await requireRole('ADMIN');
    if(typeof actor.id!=='string'||!actor.id.trim()||actor.id!==actor.id.trim()||
       actor.id.length>256||actor.id.includes('\u0000')||actor.role!=='ADMIN')return denied;
    return await db.$transaction(async tx=>{
      // Verify exact live scope and its historical issuance before reading
      // any application, session or archive state.
      const scopes=await tx.$queryRaw<ScopeRow[]>`
        SELECT p.actor_id AS "actorId",p.candidate_id AS "candidateId",p.operation,p.grant_id::text AS "grantId"
        FROM public.recruitment_archive_permissions p
        JOIN public.rbac_users u ON u.id=p.actor_id
        JOIN public.recruitment_candidates c ON c.id=p.candidate_id
        JOIN public.recruitment_archive_permission_events g ON g.grant_id=p.grant_id
          AND g.change='grant' AND g.actor_id=p.actor_id AND g.candidate_id=p.candidate_id
          AND g.operation=p.operation AND g.granted_at=p.granted_at
        WHERE p.actor_id=${actor.id} AND p.candidate_id=${proposal.candidateId}
          AND p.operation=${proposal.operation} AND u.role::text='ADMIN'
          AND NOT EXISTS(SELECT 1 FROM public.recruitment_archive_permission_events r WHERE r.grant_id=p.grant_id AND r.change='revoke')
          AND NOT pg_catalog.row_security_active('public.recruitment_archive_permissions'::regclass)
          AND NOT pg_catalog.row_security_active('public.recruitment_archive_permission_events'::regclass)
          AND NOT pg_catalog.row_security_active('public.rbac_users'::regclass)
          AND NOT pg_catalog.row_security_active('public.recruitment_candidates'::regclass)
      `;
      const scope=scopes[0];
      if(scopes.length!==1||scope.actorId!==actor.id||scope.candidateId!==proposal.candidateId||
        scope.operation!==proposal.operation||!validGrantId(scope.grantId))return denied;
      const contexts=await tx.$queryRaw<ContextRow[]>`
        SELECT c.id AS "candidateId",COALESCE(last_event.version,0) AS version,last_event.operation,
          (SELECT count(*)::text FROM public.recruitment_archive_events e WHERE e.candidate_id=c.id) AS "historyCount",
          (SELECT count(*)::text FROM public.recruitment_applications a WHERE a.candidate_id=c.id) AS "applicationCount",
          (SELECT a.status::text FROM public.recruitment_applications a WHERE a.candidate_id=c.id LIMIT 1) AS "applicationStatus",
          EXISTS(SELECT 1 FROM public.roleplay_sessions s WHERE s.recruitment_candidate_id=c.id AND
            (s.status IS NULL OR s.status::text NOT IN ('EVALUATED','PASSED','FAILED','EXPIRED','CANCELLED'))) AS "activeSession",
          EXISTS(SELECT 1 FROM public.recruitment_archive_events e WHERE e.request_id=${proposal.requestId}::uuid) AS "requestUsed"
        FROM public.recruitment_candidates c
        LEFT JOIN LATERAL(SELECT e.version,e.operation FROM public.recruitment_archive_events e
          WHERE e.candidate_id=c.id ORDER BY e.version DESC LIMIT 1) last_event ON true
        WHERE c.id=${proposal.candidateId}
          AND NOT pg_catalog.row_security_active('public.recruitment_candidates'::regclass)
          AND NOT pg_catalog.row_security_active('public.recruitment_archive_events'::regclass)
          AND NOT pg_catalog.row_security_active('public.recruitment_applications'::regclass)
          AND NOT pg_catalog.row_security_active('public.roleplay_sessions'::regclass)
      `;
      const context=contexts[0];
      if(contexts.length!==1||context.candidateId!==proposal.candidateId||
        !Number.isSafeInteger(context.version)||context.version<0||context.version>2147483647||
        context.historyCount!==String(context.version)||
        context.operation!==(context.version===0?null:context.version%2===1?'archive':'restore')||
        typeof context.activeSession!=='boolean'||typeof context.requestUsed!=='boolean'||
        !['0','1'].includes(context.applicationCount)||
        (context.applicationCount==='0'?context.applicationStatus!==null:typeof context.applicationStatus!=='string'))
        return {prepared:false as const,reason:'unverified-context' as const};
      if(context.requestUsed||context.version!==proposal.expectedVersion||
         (proposal.operation==='archive'?context.operation==='archive':context.operation!=='archive'))
        return {prepared:false as const,reason:'transition-conflict' as const};
      if(proposal.operation==='archive'&&(context.applicationCount!=='1'||
         !['REJECTED','WITHDRAWN','EXPIRED'].includes(context.applicationStatus??'')||context.activeSession))
        return {prepared:false as const,reason:'ineligible-candidate' as const};
      return {prepared:true as const,draft:{...proposal,actorId:actor.id,expectedGrantId:scope.grantId},
        requiresReconciliation:true as const,activationAuthorized:false as const};
    },{isolationLevel:'RepeatableRead',timeout:5000});
  }catch(error){
    console.error('[recruitment] Archive preparation unavailable:',safeServerErrorCategory(error));
    return {prepared:false as const,reason:'unavailable' as const};
  }
}
