// CI-only transition rehearsal, never invoked by a production service.
import assert from 'node:assert/strict';
import type { Prisma } from '@prisma/client';
import { changeCiOutboxMode, type CiOutboxControl } from './ci-audio-outbox-activation';

/** The caller owns the transaction. Mode, generation and ACL changes must
 * commit together; never catch a failed lock or DDL inside the transaction.
 * The broad table lock is a synthetic rehearsal, not a production plan. */
export async function changeCiOutboxModeAndAcl(
  tx: Pick<Prisma.TransactionClient,'$queryRaw'|'$executeRaw'|'$executeRawUnsafe'>,
  database:string,expected:CiOutboxControl,next:'PAUSED'|'OUTBOX',
):Promise<CiOutboxControl|null> {
  assert.match(database,/^rp_worker_ci_[a-f0-9]{12}$/);
  assert.ok(next==='PAUSED'||next==='OUTBOX');
  const legacy=database+'_legacy';
  const native=database+'_native';
  // This helper verifies the CI guard and current database before writes,
  // sets bounded local timeouts, and holds the control row exclusively.
  const updated=await changeCiOutboxMode(tx,database,expected,next);
  if(!updated) return null;
  // SHARE conflicts with ROW EXCLUSIVE acquired by INSERT/UPDATE/DELETE.
  // Existing nonparticipating writers must drain before the ACL commits.
  await tx.$executeRaw`LOCK TABLE public.notifications IN SHARE MODE`;
  await tx.$executeRawUnsafe('REVOKE INSERT ON public.notifications FROM "'+legacy+'"');
  await tx.$executeRawUnsafe('REVOKE EXECUTE ON FUNCTION ci_audio_outbox.deliver_restricted(bigint,integer) FROM "'+native+'"');
  if(next==='OUTBOX') {
    await tx.$executeRawUnsafe('GRANT EXECUTE ON FUNCTION ci_audio_outbox.deliver_restricted(bigint,integer) TO "'+native+'"');
  }
  const acl=await tx.$queryRaw<Array<{oldWrite:boolean;newExecute:boolean}>>`
    SELECT has_table_privilege(${legacy},'public.notifications','INSERT') AS "oldWrite",
      has_function_privilege(${native},'ci_audio_outbox.deliver_restricted(bigint,integer)','EXECUTE') AS "newExecute"
  `;
  assert.deepEqual(acl[0],{oldWrite:false,newExecute:next==='OUTBOX'});
  return updated;
}
