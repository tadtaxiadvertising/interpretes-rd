import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { lockCandidateRoleplayRecipient } from '@/lib/roleplay/candidate-recipient-lock';

type Db=Pick<PrismaClient,'$transaction'>;

/** Shared hard-delete boundary. Existing roleplay evidence must not become
 * detached from its candidate via ON DELETE SET NULL. Preserve the whole
 * expediente until a separately approved retention/archive policy exists.
 * Caller authenticates the administrator; no external side effects here.
 */
export async function deleteCandidateWithoutRoleplayHistory(db:Db,id:number) {
  if(!Number.isSafeInteger(id)||id<1||id>2147483647) return {outcome:'invalid' as const};
  return db.$transaction(async tx=>{
    if(!await lockCandidateRoleplayRecipient(tx,id)) return {outcome:'conflict' as const};
    // Lock the FK target before checking for sessions. FK-backed inserts or
    // reassignment to this candidate cannot pass a concurrent deletion.
    const candidates=await tx.$queryRaw<{id:number;legacyScore:number|null;visible:boolean}[]>`
      SELECT c.id,c.result_roleplay AS "legacyScore",
        NOT pg_catalog.row_security_active('public.recruitment_candidates'::regclass)
          AND NOT pg_catalog.row_security_active('public.roleplay_sessions'::regclass) AS visible
      FROM public.recruitment_candidates c WHERE c.id=${id}
      FOR UPDATE OF c
    `;
    if(candidates.length===0) return {outcome:'missing' as const};
    if(candidates.length!==1||candidates[0].id!==id||candidates[0].visible!==true)
      return {outcome:'conflict' as const};
    if(candidates[0].legacyScore!==null) return {outcome:'protected' as const};
    // Separate READ COMMITTED statement after waiting for the FK target.
    // Every status counts, including CANCELLED and EXPIRED.
    const rows=await tx.$queryRaw<{linked:boolean}[]>`
      SELECT EXISTS(SELECT 1 FROM public.roleplay_sessions
        WHERE recruitment_candidate_id=${id}) AS linked
    `;
    if(rows.length!==1||rows[0].linked!==false) return {outcome:'protected' as const};
    await tx.recruitmentCandidate.delete({where:{id},select:{id:true}});
    return {outcome:'deleted' as const};
  },{isolationLevel:'ReadCommitted'});
}
