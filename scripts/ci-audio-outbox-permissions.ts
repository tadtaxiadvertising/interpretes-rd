// CI-only privilege rehearsal. Roles are cluster-scoped, uniquely named
// from the disposable database, NOLOGIN, and removed in finally.
import assert from 'node:assert/strict';
import type { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import { ciOutboxNotice, deliverCiAudioOutboxBatch } from './ci-audio-outbox-delivery';
import { recordRoleplayAudioFailureIfLeaseOwned } from '../src/lib/roleplay-audio-worker-lease';

export async function exerciseCiOutboxPermissions(database:string,observer:Client,db:PrismaClient) {
  const target=readRoleplayCreationCiTarget(process.env);
  assert.match(database,/^rp_worker_ci_[a-f0-9]{12}$/);
  assert.equal(observer.host,target.host);
  assert.equal(observer.port,target.port);
  assert.equal(observer.database,database);
  const server=(await observer.query(
    'SELECT current_database() AS name,host(inet_server_addr()) AS host,inet_server_port() AS port,pg_postmaster_start_time()::text AS started'
  )).rows[0];
  assert.equal(server?.name,database);
  assert.equal(server?.port,target.port);
  const identity=await db.$queryRaw<Array<{name:string;host:string;port:number;started:string}>>`
    SELECT current_database() AS name,host(inet_server_addr()) AS host,inet_server_port() AS port,pg_postmaster_start_time()::text AS started
  `;
  assert.deepEqual(identity[0],server);
  const legacy=database+'_legacy';
  const native=database+'_native';
  for(const role of [legacy,native]) assert.match(role,/^rp_worker_ci_[a-f0-9]{12}_(legacy|native)$/);
  let created=false;
  const snapshot=async ()=>(await observer.query(
    'SELECT id,user_id::text,title,message,is_read,created_at FROM public.notifications ORDER BY id'
  )).rows;
  const eventState=async ()=>(await observer.query(
    'SELECT e.event_id::text AS id,e.job_id,e.failed_at,e.delivered_at FROM ci_audio_outbox.events e ORDER BY e.event_id'
  )).rows;
  const baseline=await snapshot();
  const originalEvents=await eventState();
  const asRole=async(role:string,run:()=>Promise<void>)=>{
    assert.ok(role===legacy||role===native);
    await observer.query('BEGIN');
    try {
      await observer.query('SET LOCAL ROLE "'+role+'"');
      assert.equal((await observer.query('SELECT current_user AS name')).rows[0]?.name,role);
      await run();
      await observer.query('COMMIT');
    } catch(error) {
      await observer.query('ROLLBACK');
      throw error;
    }
  };
  const denied=(role:string,sql:string,params:unknown[]=[])=>assert.rejects(
    asRole(role,async()=>{await observer.query(sql,params)}),{code:'42501'});
  try {
    await observer.query('BEGIN');
    try {
      for(const role of [legacy,native]) {
        await observer.query('CREATE ROLE "'+role+'" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS');
        await observer.query('GRANT USAGE ON SCHEMA public TO "'+role+'"');
        await observer.query('GRANT SELECT (id,role) ON public.user_profiles TO "'+role+'"');
      }
      await observer.query('GRANT INSERT ON public.notifications TO "'+legacy+'"');
      await observer.query('GRANT USAGE ON SCHEMA ci_audio_outbox TO "'+native+'"');
      await observer.query('GRANT SELECT, INSERT ON public.notifications TO "'+native+'"');
      await observer.query('GRANT SELECT, UPDATE (delivered_at) ON ci_audio_outbox.events TO "'+native+'"');
      await observer.query('COMMIT');
      created=true;
    } catch(error) {
      await observer.query('ROLLBACK');
      throw error;
    }
    // Demonstrate initial capability and actual revocation on the same
    // observer session, not just an application-layer flag.
    const insert='INSERT INTO public.notifications(id,title,message) VALUES($1,$2,$3)';
    await asRole(legacy,async()=>{await observer.query(insert,['ci-permission-legacy','Synthetic notice','Synthetic notice'])});
    assert.equal((await snapshot()).length,baseline.length+1);
    await observer.query('REVOKE INSERT ON public.notifications FROM "'+legacy+'"');
    await denied(legacy,insert,['ci-permission-blocked','Synthetic notice','Synthetic notice']);
    await denied(legacy,'UPDATE public.notifications SET is_read=true WHERE id=$1',['ci-permission-legacy']);
    await denied(legacy,'UPDATE ci_audio_outbox.events SET delivered_at=now()');
    await denied(legacy,'UPDATE ci_audio_outbox.activation SET mode=\'LEGACY\'');
    await observer.query('DELETE FROM public.notifications WHERE id=$1',['ci-permission-legacy']);
    assert.deepEqual(await snapshot(),baseline);
    assert.deepEqual(await eventState(),originalEvents);
    console.log('CI outbox permissions: legacy INSERT revoked and direct SQL rejected.');

    // Create a real terminal transition after the privilege boundary.
    const job={id:'ci-outbox-job-sweep',sessionId:'ci-session',scenarioId:'ci-outbox-sweep',
      sourceAudioPath:'ci/outbox-sweep.webm',attempts:5,maxAttempts:5};
    await observer.query("UPDATE public.roleplay_audio_jobs SET status='PROCESSING',attempts=5,locked_by='ci-permission-owner',locked_at=now() WHERE id=$1",[job.id]);
    assert.equal((await db.$transaction(tx=>recordRoleplayAudioFailureIfLeaseOwned(
      tx,job,'ci-permission-owner',new Error('Synthetic privilege rehearsal'),new Date())))?.shouldRetry,false);
    const pending=(await eventState()).filter(row=>row.delivered_at===null);
    assert.equal(pending.length,1);
    assert.equal(pending[0].job_id,job.id);
    const eventId=pending[0].id as string;
    // The consumer can acknowledge but cannot change event identity,
    // fabricate events, edit activation or delete existing notifications.
    await denied(native,'UPDATE ci_audio_outbox.events SET job_id=$1 WHERE event_id=$2',['ci-forged',eventId]);
    await denied(native,'INSERT INTO ci_audio_outbox.events(job_id,failed_at) VALUES($1,now())',['ci-forged']);
    await denied(native,'UPDATE ci_audio_outbox.activation SET generation=generation+1');
    await denied(native,'DELETE FROM public.notifications');
    await denied(native,'DELETE FROM ci_audio_outbox.events');
    await denied(native,'UPDATE public.notifications SET is_read=false');
    const beforeDelivery=await eventState();
    assert.deepEqual(await snapshot(),baseline);
    // SET LOCAL ROLE exercises actual ACLs in the same transaction as
    // Prisma's real consumer. It does not simulate an independent login.
    const result=await db.$transaction(async tx=>{
      await tx.$executeRawUnsafe('SET LOCAL ROLE "'+native+'"');
      const roles=await tx.$queryRaw<Array<{name:string}>>`SELECT current_user AS name`;
      assert.equal(roles[0]?.name,native);
      return deliverCiAudioOutboxBatch(tx,database,1,'isolated-event');
    },{timeout:15000});
    assert.deepEqual(result,[eventId]);
    const after=await eventState();
    assert.ok(after.find(row=>row.id===eventId)?.delivered_at);
    assert.deepEqual(after.filter(row=>row.id!==eventId),beforeDelivery.filter(row=>row.id!==eventId));
    const notices=await snapshot();
    const adminIds=['123e4567-e89b-42d3-a456-426614174000','48fb69c9-2ea0-497b-b599-bfd1845ea812'];
    const expected=adminIds.map(user=>ciOutboxNotice(database,eventId,user).id);
    assert.equal(notices.length,baseline.length+2);
    for(const id of expected) assert.ok(notices.some(row=>row.id===id));
    assert.deepEqual(notices.filter(row=>!expected.includes(row.id)),baseline);
    console.log('CI outbox permissions: restricted consumer delivery and immutable identity checks passed.');
  } finally {
    if(created) {
      // DROP OWNED is restricted to these newly created NOLOGIN roles in
      // this disposable database. Never reuse existing roles or names.
      for(const role of [legacy,native]) {
        await observer.query('DROP OWNED BY "'+role+'"');
        await observer.query('DROP ROLE "'+role+'"');
      }
    }
  }
}
