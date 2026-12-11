// CI-only privilege rehearsal. Roles are cluster-scoped, uniquely named
// from the disposable database, NOLOGIN, and removed in finally.
import assert from 'node:assert/strict';
import type { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import { CI_OUTBOX_RESTRICTED_DELIVERY_SQL } from './ci-audio-outbox-restricted-sql';
import { changeCiOutboxMode } from './ci-audio-outbox-activation';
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
  const owner=database+'_definer';
  for(const role of [legacy,native,owner]) assert.match(role,/^rp_worker_ci_[a-f0-9]{12}_(legacy|native|definer)$/);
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
      for(const role of [legacy,native,owner]) {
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

    // Replace direct writer grants with a narrowly owned fixed operation.
    // Create, revoke PUBLIC execute and transfer ownership atomically.
    await observer.query('BEGIN');
    try {
      await observer.query(CI_OUTBOX_RESTRICTED_DELIVERY_SQL);
      await observer.query('GRANT USAGE,CREATE ON SCHEMA ci_audio_outbox TO "'+owner+'"');
      await observer.query('GRANT SELECT,INSERT ON public.notifications TO "'+owner+'"');
      await observer.query('GRANT SELECT,UPDATE (delivered_at) ON ci_audio_outbox.events TO "'+owner+'"');
      // PostgreSQL row locks require UPDATE privilege on at least one column.
      // The NOLOGIN function owner can lock, but the public entry point never
      // writes activation. The consumer has no activation table privileges.
      await observer.query('GRANT SELECT,UPDATE (singleton) ON ci_audio_outbox.activation TO "'+owner+'"');
      await observer.query('ALTER FUNCTION ci_audio_outbox.deliver_restricted(bigint,integer) OWNER TO "'+owner+'"');
      await observer.query('REVOKE CREATE ON SCHEMA ci_audio_outbox FROM "'+owner+'"');
      await observer.query('REVOKE SELECT,INSERT ON public.notifications FROM "'+native+'"');
      await observer.query('REVOKE SELECT,UPDATE (delivered_at) ON ci_audio_outbox.events FROM "'+native+'"');
      await observer.query('REVOKE SELECT (id,role) ON public.user_profiles FROM "'+native+'"');
      await observer.query('GRANT EXECUTE ON FUNCTION ci_audio_outbox.deliver_restricted(bigint,integer) TO "'+native+'"');
      // Give legacy schema visibility only, so its function denial is an
      // actual EXECUTE denial rather than a missing schema grant.
      await observer.query('GRANT USAGE ON SCHEMA ci_audio_outbox TO "'+legacy+'"');
      await observer.query('COMMIT');
    } catch(error) {
      await observer.query('ROLLBACK');
      throw error;
    }
    const metadata=(await observer.query(`
      SELECT p.prosecdef,r.rolname,r.rolsuper,r.rolcanlogin,r.rolbypassrls
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_roles r ON r.oid=p.proowner
      WHERE p.oid='ci_audio_outbox.deliver_restricted(bigint,integer)'::regprocedure
    `)).rows[0];
    assert.deepEqual(metadata,{prosecdef:true,rolname:owner,rolsuper:false,rolcanlogin:false,rolbypassrls:false});
    await denied(legacy,'SELECT ci_audio_outbox.deliver_restricted(7,1)');
    await denied(native,insert,['ci-restricted-direct','Synthetic notice','Synthetic notice']);
    await denied(native,'UPDATE ci_audio_outbox.events SET delivered_at=now()');
    await denied(native,'SELECT * FROM ci_audio_outbox.events');
    await denied(native,'SELECT id FROM public.user_profiles');
    await denied(native,'UPDATE ci_audio_outbox.activation SET generation=generation+1');
    console.log('CI restricted delivery: function owner and direct SQL denials verified.');

    // Capture another real failure, then deliver it solely through EXECUTE.
    await observer.query("UPDATE public.roleplay_audio_jobs SET status='PROCESSING',attempts=5,locked_by='ci-permission-owner',locked_at=now() WHERE id=$1",[job.id]);
    assert.equal((await db.$transaction(tx=>recordRoleplayAudioFailureIfLeaseOwned(
      tx,job,'ci-permission-owner',new Error('Synthetic restricted delivery'),new Date())))?.shouldRetry,false);
    const restrictedBefore=await eventState();
    const pendingRestricted=restrictedBefore.filter(row=>row.delivered_at===null);
    assert.equal(pendingRestricted.length,1);
    const restrictedId=pendingRestricted[0].id as string;
    assert.match(restrictedId,/^[1-9][0-9]{0,18}$/);
    const restrictedBase=await snapshot();
    const call=async(generation:number,limit=1)=>{
      let ids:string[]=[];
      await asRole(native,async()=>{
        ids=(await observer.query('SELECT ci_audio_outbox.deliver_restricted($1::bigint,$2::integer) AS ids',[generation,limit])).rows[0].ids;
      });
      return ids;
    };
    await assert.rejects(call(7,51),{code:'22023'});
    assert.deepEqual(await call(6),[]);
    assert.deepEqual(await eventState(),restrictedBefore);
    assert.deepEqual(await snapshot(),restrictedBase);
    const paused=await db.$transaction(tx=>changeCiOutboxMode(
      tx,database,{mode:'OUTBOX',generation:'7',irreversible:true},'PAUSED'));
    assert.deepEqual(paused,{mode:'PAUSED',generation:'8',irreversible:true});
    assert.ok(paused);
    assert.deepEqual(await call(8),[]);
    const resumed=await db.$transaction(tx=>changeCiOutboxMode(tx,database,paused,'OUTBOX'));
    assert.deepEqual(resumed,{mode:'OUTBOX',generation:'9',irreversible:true});
    assert.deepEqual(await call(7),[]);
    assert.deepEqual(await eventState(),restrictedBefore);
    assert.deepEqual(await snapshot(),restrictedBase);

    await observer.query("UPDATE public.user_profiles SET role='interpreter' WHERE lower(role)='admin'");
    assert.deepEqual(await call(9),[]);
    assert.deepEqual(await eventState(),restrictedBefore);
    await observer.query("UPDATE public.user_profiles SET role='admin' WHERE id=$1",[adminIds[0]]);
    await observer.query("UPDATE public.user_profiles SET role='ADMIN' WHERE id=$1",[adminIds[1]]);
    const projected=adminIds.map(user=>ciOutboxNotice(database,restrictedId,user));
    await db.notification.createMany({data:[{...projected[0],title:'Unexpected restricted fixture'}]});
    const collision=await snapshot();
    await assert.rejects(call(9),/Notification identity mismatch/);
    assert.deepEqual(await snapshot(),collision);
    assert.deepEqual(await eventState(),restrictedBefore);
    await observer.query('DELETE FROM public.notifications WHERE id=$1',[projected[0].id]);
    // Reject the acknowledgement after notification writes; transaction
    // failure must leave neither newly inserted notice nor delivered_at.
    await observer.query('ALTER TABLE ci_audio_outbox.events ADD CONSTRAINT ci_restricted_reject_ack CHECK (event_id <> '+restrictedId+' OR delivered_at IS NULL)');
    await assert.rejects(call(9),{code:'23514'});
    assert.deepEqual(await snapshot(),restrictedBase);
    assert.deepEqual(await eventState(),restrictedBefore);
    await observer.query('ALTER TABLE ci_audio_outbox.events DROP CONSTRAINT ci_restricted_reject_ack');
    await db.notification.createMany({data:[{...projected[0],isRead:true}]});
    const read=(await snapshot()).find(row=>row.id===projected[0].id);
    assert.equal(read?.is_read,true);
    // A temporary relation with the same name must not redirect writes.
    let restrictedResult:string[]=[];
    await asRole(native,async()=>{
      await observer.query('CREATE TEMP TABLE notifications(id text) ON COMMIT DROP');
      restrictedResult=(await observer.query('SELECT ci_audio_outbox.deliver_restricted(9,1) AS ids')).rows[0].ids;
      assert.equal((await observer.query('SELECT count(*)::int AS n FROM pg_temp.notifications')).rows[0].n,0);
    });
    assert.deepEqual(restrictedResult,[restrictedId]);
    const restrictedAfter=await eventState();
    assert.ok(restrictedAfter.find(row=>row.id===restrictedId)?.delivered_at);
    assert.deepEqual(restrictedAfter.filter(row=>row.id!==restrictedId),restrictedBefore.filter(row=>row.id!==restrictedId));
    const finalNotices=await snapshot();
    assert.equal(finalNotices.length,restrictedBase.length+2);
    assert.deepEqual(finalNotices.find(row=>row.id===projected[0].id),read);
    for(const row of projected) assert.ok(finalNotices.some(notice=>notice.id===row.id&&notice.user_id===row.userId&&notice.title===row.title));
    assert.deepEqual(finalNotices.filter(row=>!projected.some(p=>p.id===row.id)),restrictedBase);
    assert.deepEqual(await call(9),[]);
    assert.deepEqual(await snapshot(),finalNotices);
    assert.deepEqual(await eventState(),restrictedAfter);
    console.log('CI restricted delivery verified: EXECUTE only, generation gate, no recipients, identity collision, atomic acknowledgement, search path and read state.');

  } finally {
    if(created) {
      // DROP OWNED is restricted to these newly created NOLOGIN roles in
      // this disposable database. Never reuse existing roles or names.
      for(const role of [legacy,native,owner]) {
        await observer.query('DROP OWNED BY "'+role+'"');
        await observer.query('DROP ROLE "'+role+'"');
      }
    }
  }
}
