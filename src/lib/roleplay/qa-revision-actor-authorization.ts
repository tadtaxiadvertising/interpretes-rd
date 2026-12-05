import 'server-only';
import type { Prisma } from '@prisma/client';
import { requireRole } from '@/lib/auth-rbac';

type Tx = Pick<Prisma.TransactionClient,'$queryRaw'>;
type Duty = 'request' | 'approve';
type PermissionRow = {actorId:string; duty:string};

/**
 * Experimental check of the CURRENT authenticated Auth.js actor only.
 * A generic admin role is insufficient; the staged registry must contain
 * the dedicated duty for this immutable ID. No email fallback, caller ID,
 * session claim, or browser metadata may confer the duty.
 *
 * Not a route or a proof of an actual approval. A future service must bind
 * each authenticated act to the exact stored request and recheck entitlements
 * under transaction locks before committing. No permissions are provisioned.
 */
export async function authorizeQaRevisionActor(tx:Tx,duty:Duty) {
  const denied={authorized:false as const,reason:'permission-unavailable' as const};
  if (duty!=='request' && duty!=='approve') return denied;
  // Existing server authentication checks token identity and current DB role.
  // Authentication errors and database failures propagate; never fall back.
  const actor=await requireRole('ADMIN');
  if (typeof actor.id!=='string' || !actor.id.trim() || actor.id!==actor.id.trim() ||
      actor.id.length>256 || actor.role!=='ADMIN') return denied;
  const rows=await tx.$queryRaw<PermissionRow[]>`
    SELECT p.actor_id AS "actorId",p.duty
    FROM public.roleplay_qa_actor_permissions p
    JOIN public.rbac_users u ON u.id=p.actor_id
    WHERE p.actor_id=${actor.id} AND p.duty=${duty}
      AND u.role::text='ADMIN'
      AND NOT pg_catalog.row_security_active('public.rbac_users'::regclass)
      AND NOT pg_catalog.row_security_active('public.roleplay_qa_actor_permissions'::regclass)
  `;
  if (rows.length!==1 || rows[0].actorId!==actor.id || rows[0].duty!==duty) return denied;
  return {authorized:true as const,actorId:actor.id,duty,activationAuthorized:false as const};
}
