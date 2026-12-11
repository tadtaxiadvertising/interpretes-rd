// CI-only logical restore rehearsal. No production schema or backup access.
import assert from 'node:assert/strict';
import type { Client } from 'pg';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import { notificationEventRow } from '../src/lib/notifications/notification-event-row';

type CapturedEvent={event_id:string;event_uuid:string;job_id:string;failed_at:Date;delivered_at:Date|null};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const admin='123e4567-e89b-42d3-a456-426614174000';
function project(event:CapturedEvent) {
  assert.match(event.event_uuid,uuid);
  return notificationEventRow({
    userId:admin,eventKey:'ci.roleplay.audio.outbox.v2:'+event.event_uuid,
    title:'Procesamiento de audio fallido',
    message:'Una conversión agotó sus intentos. Revisa los trabajos fallidos en la cola de audio.',
    category:'roleplay',type:'error',link:'/admin/roleplay-audio-jobs',
  });
}

export async function exerciseCiOutboxRestoreIdentity(database:string,observer:Client) {
  const target=readRoleplayCreationCiTarget(process.env);
  assert.match(database,/^rp_worker_ci_[a-f0-9]{12}$/);
  assert.equal(observer.host,target.host);
  assert.equal(observer.port,target.port);
  assert.equal(observer.database,database);
  assert.equal((await observer.query('SELECT current_database() AS name')).rows[0]?.name,database);
  // Two fixed synthetic schemas in the same disposable database simulate
  // an original timeline and a restored earlier logical snapshot.
  const source='ci_outbox_identity_source';
  const restored='ci_outbox_identity_restored';
  type Timeline=typeof source|typeof restored;
  const table=(timeline:Timeline)=>{
    assert.ok(timeline===source||timeline===restored);
    return timeline+'.events';
  };
  const rows=async(timeline:Timeline):Promise<CapturedEvent[]> => (await observer.query(
    'SELECT e.event_id::text AS event_id,e.event_uuid::text AS event_uuid,e.job_id,e.failed_at,e.delivered_at FROM '+table(timeline)+' e ORDER BY e.event_id'
  )).rows;
  const capture=async(timeline:Timeline,jobId:string,failedAt:Date)=>{
    const result=await observer.query('INSERT INTO '+table(timeline)+
      '(job_id,failed_at) VALUES($1,$2) RETURNING event_id::text AS event_id,event_uuid::text AS event_uuid,job_id,failed_at,delivered_at',[jobId,failedAt]);
    const event=result.rows[0] as CapturedEvent;
    assert.match(event.event_uuid,uuid);
    return event;
  };
  for(const timeline of [source,restored] as const) {
    await observer.query('CREATE SCHEMA '+timeline);
    await observer.query('CREATE TABLE '+table(timeline)+`(
      event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      event_uuid uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
      job_id text NOT NULL,
      failed_at timestamptz NOT NULL,
      delivered_at timestamptz
    )`);
  }
  const timestamp=new Date('2026-12-10T18:00:00.123Z');
  const common=await capture(source,'ci-restore-job',timestamp);
  const snapshot=await rows(source);
  assert.deepEqual(snapshot,[common]);
  const divergentOriginal=await capture(source,'ci-restore-job',timestamp);
  // Logical copy preserves the captured identity and original sequence;
  // the restored allocator resumes from the snapshot, not the later source.
  for(const event of snapshot) {
    await observer.query('INSERT INTO '+table(restored)+
      '(event_id,event_uuid,job_id,failed_at,delivered_at) OVERRIDING SYSTEM VALUE VALUES($1,$2,$3,$4,$5)',
      [event.event_id,event.event_uuid,event.job_id,event.failed_at,event.delivered_at]);
  }
  await observer.query("SELECT setval(pg_get_serial_sequence('ci_outbox_identity_restored.events','event_id'),$1::bigint,true)",[common.event_id]);
  assert.deepEqual(await rows(restored),snapshot);
  const divergentRestored=await capture(restored,'ci-restore-job',timestamp);
  assert.equal(divergentOriginal.event_id,divergentRestored.event_id);
  assert.equal(divergentOriginal.job_id,divergentRestored.job_id);
  assert.equal(divergentOriginal.failed_at.getTime(),divergentRestored.failed_at.getTime());
  assert.notEqual(divergentOriginal.event_uuid,divergentRestored.event_uuid);
  assert.notEqual(project(divergentOriginal).id,project(divergentRestored).id);
  assert.deepEqual(project((await rows(restored))[0]),project(common));
  assert.equal(new Set([common,divergentOriginal,divergentRestored].map(event=>project(event).id)).size,3);

  // Replaying a copied event into the same notice store is idempotent.
  // This is a shared synthetic ledger, not a claim that all notices
  // survive restoration of an older database.
  const baseline=(await observer.query('SELECT count(*)::int AS n FROM public.notifications')).rows[0].n;
  const deliver=async(event:CapturedEvent)=>{
    const row=project(event);
    await observer.query(`INSERT INTO public.notifications(id,user_id,title,message,category,type,link)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`,
      [row.id,row.userId,row.title,row.message,row.category,row.type,row.link]);
    return row.id;
  };
  const commonNotice=await deliver(common);
  await observer.query('UPDATE public.notifications SET is_read=true WHERE id=$1',[commonNotice]);
  const preserved=(await observer.query('SELECT * FROM public.notifications WHERE id=$1',[commonNotice])).rows[0];
  assert.equal(preserved.is_read,true);
  assert.equal(await deliver((await rows(restored))[0]),commonNotice);
  assert.deepEqual((await observer.query('SELECT * FROM public.notifications WHERE id=$1',[commonNotice])).rows[0],preserved);
  await deliver(divergentOriginal);
  await deliver(divergentRestored);
  assert.equal((await observer.query('SELECT count(*)::int AS n FROM public.notifications')).rows[0].n,baseline+3);
  // A repeated captured UUID cannot silently overwrite an event in a timeline.
  await assert.rejects(observer.query('INSERT INTO '+table(restored)+
    '(event_uuid,job_id,failed_at) VALUES($1,$2,$3)',[common.event_uuid,'ci-other-job',timestamp]),{code:'23505'});
  assert.equal((await rows(restored)).length,2);
  console.log('CI outbox restore identity verified: logical snapshot UUID preserved, sequence reuse distinguished, duplicate UUID rejected and read state retained.');
}
