// CI-only cooperative activation protocol. Not a production permission gate.
import assert from 'node:assert/strict';
import type { Prisma } from '@prisma/client';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';

type ControlTx = Pick<Prisma.TransactionClient,'$queryRaw'|'$executeRaw'>;
export type CiOutboxMode = 'LEGACY'|'PAUSED'|'OUTBOX';
export type CiOutboxControl = {mode:CiOutboxMode; generation:string; irreversible:boolean};

async function guard(tx:ControlTx,database:string) {
  readRoleplayCreationCiTarget(process.env);
  assert.match(database,/^rp_worker_ci_[a-f0-9]{12}$/);
  const rows=await tx.$queryRaw<Array<{name:string}>>`SELECT current_database() AS name`;
  assert.equal(rows[0]?.name,database);
  await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
  await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
}

/** A shared row lock must remain held through the entire emitting transaction.
 * A nonparticipating legacy binary is NOT fenced by this protocol. */
export async function acquireCiOutboxEmitter(
  tx:ControlTx,database:string,mode:'LEGACY'|'OUTBOX',generation:string,
):Promise<boolean> {
  await guard(tx,database);
  assert.ok(mode==='LEGACY'||mode==='OUTBOX');
  assert.match(generation,/^[1-9][0-9]{0,18}$/);
  const rows=await tx.$queryRaw<CiOutboxControl[]>`
    SELECT mode,generation::text AS generation,irreversible
    FROM ci_audio_outbox.activation WHERE singleton=true FOR SHARE
  `;
  const row=rows[0];
  return !!row && row.mode===mode && row.generation===generation;
}

/** PAUSED is the mandatory intermediate state. Once native delivery has
 * been enabled, a rollback to LEGACY is prohibited in this prototype,
 * even if no native notice has yet been emitted. */
export async function changeCiOutboxMode(
  tx:ControlTx,database:string,expected:CiOutboxControl,next:CiOutboxMode,
):Promise<CiOutboxControl|null> {
  await guard(tx,database);
  assert.match(expected.generation,/^[1-9][0-9]{0,18}$/);
  const rows=await tx.$queryRaw<CiOutboxControl[]>`
    SELECT mode,generation::text AS generation,irreversible
    FROM ci_audio_outbox.activation WHERE singleton=true FOR UPDATE
  `;
  const row=rows[0];
  if(!row||row.mode!==expected.mode||row.generation!==expected.generation||
     row.irreversible!==expected.irreversible) return null;
  const allowed=(row.mode==='LEGACY'&&next==='PAUSED')||
    (row.mode==='OUTBOX'&&next==='PAUSED')||
    (row.mode==='PAUSED'&&next==='OUTBOX')||
    (row.mode==='PAUSED'&&next==='LEGACY'&&!row.irreversible);
  if(!allowed) return null;
  const updated=await tx.$queryRaw<CiOutboxControl[]>`
    UPDATE ci_audio_outbox.activation
    SET mode=${next},generation=generation+1,
      irreversible=irreversible OR ${next==='OUTBOX'}
    WHERE singleton=true
    RETURNING mode,generation::text AS generation,irreversible
  `;
  assert.equal(updated.length,1);
  return updated[0];
}
