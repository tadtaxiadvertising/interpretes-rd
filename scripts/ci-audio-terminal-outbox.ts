// CI-only design prototype. Never install this trigger in production.
// Called only by the disposable lease harness after its existing assertions.
import assert from 'node:assert/strict';
import type { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import { ciOutboxNotice, deliverCiAudioOutboxBatch } from './ci-audio-outbox-delivery';
import { acquireCiOutboxEmitter, changeCiOutboxMode, type CiOutboxControl, type CiOutboxMode } from './ci-audio-outbox-activation';
import { exerciseCiOutboxPermissions } from './ci-audio-outbox-permissions';
import { audioFailureEventRow, notifyAudioJobFailures } from '../src/lib/notifications/notify-audio-job-failures';
import { failExhaustedRoleplayAudioLeases, recordRoleplayAudioFailureIfLeaseOwned, type ClaimedAudioJob } from '../src/lib/roleplay-audio-worker-lease';

export async function exerciseCiAudioTerminalOutbox(
  database: string, observer: Client, first: PrismaClient, second: PrismaClient,
): Promise<void> {
  const target = readRoleplayCreationCiTarget(process.env);
  assert.match(database, /^rp_worker_ci_[a-f0-9]{12}$/);
  // The caller constructs all clients from the validated loopback target.
  // A published Docker port can report the container's internal address
  // from inet_server_addr(); that is not the address the client dialed.
  assert.equal(observer.host, target.host);
  assert.equal(observer.port, target.port);
  assert.equal(observer.database, database);
  const identity = 'SELECT current_database() AS name, host(inet_server_addr()) AS host, inet_server_port() AS port, pg_postmaster_start_time()::text AS started';
  const observed = (await observer.query(identity)).rows[0];
  assert.equal(observed?.name, database);
  assert.equal(observed?.port, target.port);
  assert.ok(typeof observed?.host === 'string' && observed.host.length > 0);
  assert.ok(typeof observed?.started === 'string' && observed.started.length > 0);
  for (const client of [first, second]) {
    const rows = await client.$queryRaw<Array<{name: string; host: string; port: number; started: string}>>`
      SELECT current_database() AS name, host(inet_server_addr()) AS host, inet_server_port() AS port, pg_postmaster_start_time()::text AS started
    `;
    assert.deepEqual(rows[0], {name: database, host: observed.host, port: observed.port, started: observed.started});
  }
  console.log('CI outbox: disposable database identity verified.');
  // Sequence identity distinguishes two terminal transitions even when
  // their timestamps coincide. No FK cascade, audio paths or error payloads.
  await observer.query(`
    CREATE SCHEMA ci_audio_outbox;
    CREATE TABLE ci_audio_outbox.events (
      event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      job_id text NOT NULL,
      failed_at timestamptz NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      delivered_at timestamptz
    );
    CREATE INDEX ci_audio_outbox_pending ON ci_audio_outbox.events(event_id) WHERE delivered_at IS NULL;
    CREATE FUNCTION ci_audio_outbox.capture_failure() RETURNS trigger
      LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $ci_outbox$
      BEGIN
        INSERT INTO ci_audio_outbox.events(job_id, failed_at)
          VALUES (NEW.id, NEW.updated_at);
        RETURN NEW;
      END;
      $ci_outbox$;
    CREATE TRIGGER ci_audio_outbox_terminal
      AFTER UPDATE OF status ON public.roleplay_audio_jobs
      FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'FAILED')
      EXECUTE FUNCTION ci_audio_outbox.capture_failure();
    INSERT INTO public.roleplay_scenarios VALUES ('ci-outbox-normal'), ('ci-outbox-sweep');
    INSERT INTO public.roleplay_responses (id, scenario_id, source_audio_path, audio_status)
      VALUES ('ci-outbox-response-normal','ci-outbox-normal','ci/outbox-normal.webm','PROCESSING'),
             ('ci-outbox-response-sweep','ci-outbox-sweep','ci/outbox-sweep.webm','PROCESSING');
    INSERT INTO public.roleplay_audio_jobs
      (id,session_id,scenario_id,source_audio_path,status,attempts,max_attempts,locked_at,locked_by,updated_at)
      VALUES ('ci-outbox-job-normal','ci-session','ci-outbox-normal','ci/outbox-normal.webm','PROCESSING',5,5,now(),'ci-outbox-owner',now()),
             ('ci-outbox-job-sweep','ci-session','ci-outbox-sweep','ci/outbox-sweep.webm','PROCESSING',5,5,now()-interval '6 minutes','ci-outbox-crash',now());
  `);
  console.log('CI outbox: fixture schema and trigger installed.');
  const events = async () => {
    const rows = (await observer.query(
      'SELECT e.event_id::text AS event_id, e.job_id, e.failed_at, e.recorded_at, e.delivered_at FROM ci_audio_outbox.events AS e ORDER BY e.event_id'
    )).rows;
    // Check numeric order even when rollback gaps cross a decimal boundary.
    for (let i=1;i<rows.length;i++) {
      assert.ok(BigInt(rows[i-1].event_id)<BigInt(rows[i].event_id),'Outbox IDs must be numerically ordered');
    }
    return rows;
  };
  const state = async (id: string) => (await observer.query(
    'SELECT j.status::text, j.locked_by, j.attempts, r.audio_status::text, r.processing_error FROM public.roleplay_audio_jobs j JOIN public.roleplay_responses r ON r.scenario_id=j.scenario_id WHERE j.id=$1', [id]
  )).rows[0];
  const normal: ClaimedAudioJob = {
    id:'ci-outbox-job-normal', sessionId:'ci-session', scenarioId:'ci-outbox-normal',
    sourceAudioPath:'ci/outbox-normal.webm', attempts:5, maxAttempts:5,
  };
  const failedAt = new Date(Date.now() - 48 * 3600000);
  const failure = (tx: Parameters<typeof recordRoleplayAudioFailureIfLeaseOwned>[0], owner: string) =>
    recordRoleplayAudioFailureIfLeaseOwned(tx,normal,owner,new Error('fixture-private-outbox-error'),failedAt);
  // A retryable failure must not create a terminal event.
  await observer.query("UPDATE public.roleplay_audio_jobs SET attempts=4 WHERE id=$1",[normal.id]);
  const retry = await first.$transaction(tx => recordRoleplayAudioFailureIfLeaseOwned(
    tx,{...normal,attempts:4},'ci-outbox-owner',new Error('Synthetic retry'),failedAt));
  assert.equal(retry?.shouldRetry,true);
  assert.equal((await state(normal.id)).status,'PENDING');
  assert.deepEqual(await events(),[]);
  await observer.query("UPDATE public.roleplay_audio_jobs SET status='PROCESSING', attempts=5, locked_at=now(), locked_by='ci-outbox-owner' WHERE id=$1",[normal.id]);
  const before = await state(normal.id);
  assert.deepEqual(await events(), []);
  assert.equal(await first.$transaction(tx => failure(tx,'ci-foreign-owner')),null);
  assert.deepEqual(await events(), []);
  // An outbox write failure must prevent a terminal state from committing.
  await observer.query("ALTER TABLE ci_audio_outbox.events ADD CONSTRAINT ci_reject_event CHECK (job_id <> 'ci-outbox-job-normal')");
  await assert.rejects(first.$transaction(tx => failure(tx,'ci-outbox-owner')));
  assert.deepEqual(await state(normal.id),before);
  assert.deepEqual(await events(),[]);
  await observer.query('ALTER TABLE ci_audio_outbox.events DROP CONSTRAINT ci_reject_event');
  await assert.rejects(first.$transaction(async tx => {
    assert.equal((await failure(tx,'ci-outbox-owner'))?.shouldRetry,false);
    assert.deepEqual(await events(),[]);
    assert.deepEqual(await state(normal.id),before);
    throw new Error('Synthetic outbox rollback');
  }), /Synthetic outbox rollback/);
  assert.deepEqual(await state(normal.id),before);
  assert.deepEqual(await events(),[]);
  await first.$transaction(async tx => {
    assert.equal((await failure(tx,'ci-outbox-owner'))?.shouldRetry,false);
    assert.deepEqual(await events(),[]);
  });
  const original = (await events())[0];
  assert.equal(original.job_id,normal.id);
  assert.equal(original.failed_at.getTime(),failedAt.getTime());
  assert.equal(original.delivered_at,null);
  assert.equal((await state(normal.id)).audio_status,'FAILED');
  assert.equal(await second.$transaction(tx => failure(tx,'ci-outbox-owner')),null);
  console.log('CI outbox: terminal capture and rollback verified.');
  // Requeue simulation: no dependency on the current state or timestamp.
  await observer.query("UPDATE public.roleplay_audio_jobs SET status='PENDING', attempts=0, updated_at=now() WHERE id=$1",[normal.id]);
  assert.deepEqual(await events(),[original]);
  await observer.query("UPDATE public.roleplay_audio_jobs SET status='PROCESSING', attempts=5, locked_by='ci-outbox-owner', locked_at=now() WHERE id=$1",[normal.id]);
  assert.equal((await first.$transaction(tx => failure(tx,'ci-outbox-owner')))?.shouldRetry,false);
  const repeated = await events();
  assert.equal(repeated.length,2);
  assert.notEqual(repeated[1].event_id,original.event_id);
  assert.equal(repeated[1].failed_at.getTime(),original.failed_at.getTime());
  // An UPDATE of an already FAILED row must not create a third event.
  await observer.query("UPDATE public.roleplay_audio_jobs SET status='FAILED', updated_at=now() WHERE id=$1",[normal.id]);
  assert.deepEqual(await events(),repeated);
  console.log('CI outbox: repeated transitions verified.');
  // The existing sweep path is covered without changes to its SQL.
  const beforeSweep = await state('ci-outbox-job-sweep');
  await assert.rejects(first.$transaction(async tx => {
    const batch = await failExhaustedRoleplayAudioLeases(tx,5);
    assert.deepEqual(batch.map(row=>row.id),['ci-outbox-job-sweep']);
    assert.deepEqual(await events(),repeated);
    throw new Error('Synthetic sweep outbox rollback');
  }), /Synthetic sweep outbox rollback/);
  assert.deepEqual(await state('ci-outbox-job-sweep'),beforeSweep);
  assert.deepEqual(await events(),repeated);
  const batches = await Promise.all([
    failExhaustedRoleplayAudioLeases(first,5),
    failExhaustedRoleplayAudioLeases(second,5),
  ]);
  const swept = batches.flat();
  assert.deepEqual(swept.map(row=>row.id),['ci-outbox-job-sweep']);
  const all = await events();
  assert.equal(all.length,3);
  assert.equal(all[2].job_id,'ci-outbox-job-sweep');
  assert.equal(all[2].failed_at.getTime(),swept[0].failedAt.getTime());
  assert.deepEqual(await failExhaustedRoleplayAudioLeases(second,5),[]);
  assert.deepEqual(await events(),all);
  console.log('CI outbox: concurrent sweep verified.');
  // Cascading job deletion must not erase pending events.
  // The minimal response fixture has a non-cascading FK. Remove that
  // response explicitly before exercising the real queue's cascade.
  await observer.query('DELETE FROM public.roleplay_responses WHERE scenario_id=$1',[normal.scenarioId]);
  await observer.query('DELETE FROM public.roleplay_scenarios WHERE id=$1',[normal.scenarioId]);
  assert.equal((await observer.query('SELECT count(*)::int AS n FROM public.roleplay_audio_jobs WHERE id=$1',[normal.id])).rows[0].n,0);
  assert.deepEqual(await events(),all);
  assert.doesNotMatch(JSON.stringify(all),/fixture-private-outbox-error|ci\/outbox-/);
  console.log('CI-only terminal outbox prototype verified: atomic capture, rollback, old events, same-timestamp transitions, concurrent sweep and cascade retention.');

  // Exercise the consumer against the actual committed capture events and
  // previously created notification fixtures, including the deleted job.
  const adminIds = ['123e4567-e89b-42d3-a456-426614174000', '48fb69c9-2ea0-497b-b599-bfd1845ea812'];
  const ids: string[] = all.map(row => row.event_id);
  const expected = ids.flatMap(id => adminIds.map(userId => ciOutboxNotice(database,id,userId)));
  const noticeRows = async () => (await observer.query(
    'SELECT id,user_id::text,title,message,type,category,link,is_read,created_at FROM public.notifications ORDER BY id'
  )).rows;
  const baseline = await noticeRows();
  const deliver = (db: PrismaClient, limit = 50) => db.$transaction(
    tx => deliverCiAudioOutboxBatch(tx,database,limit), {maxWait:3000,timeout:15000});
  assert.equal(new Set(expected.map(row=>row.id)).size,6);
  // A wrong destination or invalid batch bound cannot acknowledge events.
  await assert.rejects(first.$transaction(tx => deliverCiAudioOutboxBatch(tx,'interpreters_e2e')));
  await assert.rejects(deliver(first,51));
  assert.deepEqual(await events(),all);
  // No admin is a recoverable condition, not a successful delivery.
  await observer.query("UPDATE public.user_profiles SET role='interpreter' WHERE lower(role)='admin'");
  assert.deepEqual(await deliver(first),[]);
  assert.deepEqual(await events(),all);
  assert.deepEqual(await noticeRows(),baseline);
  await observer.query("UPDATE public.user_profiles SET role='admin' WHERE id=$1",[adminIds[0]]);
  await observer.query("UPDATE public.user_profiles SET role='ADMIN' WHERE id=$1",[adminIds[1]]);

  // Reject the second event's notice after the first event was processed.
  const rejectId = expected[2].id;
  assert.match(rejectId,/^[a-f0-9]{64}$/);
  await observer.query("ALTER TABLE public.notifications ADD CONSTRAINT ci_reject_outbox_notice CHECK (id <> '"+rejectId+"')");
  await assert.rejects(deliver(first));
  assert.deepEqual(await events(),all);
  assert.deepEqual(await noticeRows(),baseline);
  await observer.query('ALTER TABLE public.notifications DROP CONSTRAINT ci_reject_outbox_notice');
  // Reject acknowledgement after notice INSERT; both must roll back.
  await observer.query('ALTER TABLE ci_audio_outbox.events ADD CONSTRAINT ci_reject_outbox_ack CHECK (delivered_at IS NULL)');
  await assert.rejects(deliver(second));
  assert.deepEqual(await events(),all);
  assert.deepEqual(await noticeRows(),baseline);
  await observer.query('ALTER TABLE ci_audio_outbox.events DROP CONSTRAINT ci_reject_outbox_ack');

  // Existing unexpected data under a stable key is not proof of delivery.
  await first.notification.createMany({data:[{...expected[0],title:'Unexpected fixture title'}]});
  const collision = await noticeRows();
  await assert.rejects(deliver(first),/notification identity mismatch/);
  assert.deepEqual(await events(),all);
  assert.deepEqual(await noticeRows(),collision);
  await observer.query('DELETE FROM public.notifications WHERE id=$1',[expected[0].id]);
  // An exact replayed notice must preserve its existing read state and date.
  await first.notification.createMany({data:[{...expected[0],isRead:true}]});
  const preexisting = (await noticeRows()).find(row => row.id === expected[0].id);
  assert.equal(preexisting?.is_read,true);

  // A consumer interrupted before commit must leave both rows and events
  // unchanged, even after an apparently successful in-transaction result.
  await assert.rejects(first.$transaction(async tx => {
    assert.deepEqual(await deliverCiAudioOutboxBatch(tx,database,1),[ids[0]]);
    assert.deepEqual(await events(),all);
    assert.equal((await noticeRows()).length,baseline.length+1);
    throw new Error('Synthetic delivery interruption');
  },{timeout:15000}),/Synthetic delivery interruption/);
  assert.deepEqual(await events(),all);
  assert.equal((await noticeRows()).length,baseline.length+1);

  // Hold the first event externally while two consumers lock disjoint rows.
  await observer.query('BEGIN');
  try {
    await observer.query('SELECT event_id FROM ci_audio_outbox.events WHERE event_id=$1 FOR UPDATE',[ids[0]]);
    await first.$transaction(async tx => {
      assert.deepEqual(await deliverCiAudioOutboxBatch(tx,database,1),[ids[1]]);
      assert.deepEqual(await deliver(second,1),[ids[2]]);
      const visible = await events();
      assert.equal(visible[0].delivered_at,null);
      assert.equal(visible[1].delivered_at,null);
      assert.ok(visible[2].delivered_at);
    },{timeout:15000});
    assert.deepEqual(await deliver(second),[]);
  } finally { await observer.query('ROLLBACK'); }
  assert.deepEqual(await deliver(first),[ids[0]]);
  const delivered = await events();
  assert.equal(delivered.length,3);
  for (const row of delivered) assert.ok(row.delivered_at instanceof Date);
  const notices = await noticeRows();
  assert.equal(notices.length,baseline.length+6);
  assert.deepEqual(notices.find(row=>row.id===expected[0].id),preexisting);
  for (const row of expected) {
    const observed = notices.find(n=>n.id===row.id);
    assert.ok(observed);
    assert.equal(observed.user_id,row.userId);
    assert.equal(observed.title,row.title);
    assert.equal(observed.message,row.message);
    assert.equal(observed.link,row.link);
    if (row.id!==expected[0].id) assert.equal(observed.is_read,false);
  }
  assert.deepEqual(notices.filter(row=>!expected.some(n=>n.id===row.id)),baseline);
  assert.deepEqual(await Promise.all([deliver(first),deliver(second)]),[[],[]]);
  assert.deepEqual(await events(),delivered);
  assert.deepEqual(await noticeRows(),notices);
  console.log('CI outbox delivery verified: atomic rollback, no recipients, key collision rejection, concurrent consumers, read state and durable old events.');

  // Test only exact captured legacy events; not the mutable-state legacy
  // reconciler. No previously delivered event switches identity mode.
  const bridge = (db: PrismaClient, limit = 50) => db.$transaction(
    tx => deliverCiAudioOutboxBatch(tx,database,limit,'legacy-compatible'),
    {maxWait:3000,timeout:15000});
  const bridgeBase = await noticeRows();
  const bridgeFailures = [];
  for (const suffix of ['legacy-first','bridge-first','concurrent']) {
    const scenarioId = 'ci-outbox-bridge-'+suffix;
    const jobId = scenarioId+'-job';
    const sourceAudioPath = 'ci/outbox-bridge-'+suffix+'.webm';
    const at = new Date(Date.now()-1000);
    await observer.query('INSERT INTO public.roleplay_scenarios VALUES ($1)',[scenarioId]);
    await observer.query(
      "INSERT INTO public.roleplay_responses (id,scenario_id,source_audio_path,audio_status) VALUES ($1,$2,$3,'PROCESSING')",
      [scenarioId+'-response',scenarioId,sourceAudioPath]);
    await observer.query(
      "INSERT INTO public.roleplay_audio_jobs (id,session_id,scenario_id,source_audio_path,status,attempts,max_attempts,locked_at,locked_by,updated_at) VALUES ($1,'ci-session',$2,$3,'PROCESSING',5,5,now(),'ci-bridge-owner',now())",
      [jobId,scenarioId,sourceAudioPath]);
    const job: ClaimedAudioJob = {id:jobId,sessionId:'ci-session',scenarioId,sourceAudioPath,attempts:5,maxAttempts:5};
    assert.equal((await first.$transaction(tx=>recordRoleplayAudioFailureIfLeaseOwned(
      tx,job,'ci-bridge-owner',new Error('Synthetic bridge failure'),at)))?.shouldRetry,false);
    const pending = (await events()).filter(row=>row.job_id===jobId);
    assert.equal(pending.length,1);
    assert.equal(pending[0].delivered_at,null);
    assert.equal(pending[0].failed_at.getTime(),at.getTime());
    const canonical = (await observer.query(
      "SELECT to_char(failed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS iso FROM ci_audio_outbox.events WHERE event_id=$1",
      [pending[0].event_id])).rows[0];
    assert.equal(canonical?.iso,at.toISOString());
    bridgeFailures.push({job,at,eventId:pending[0].event_id as string});
  }
  console.log('CI legacy bridge: captured fixture timestamps verified.');
  const [legacyFirst,bridgeFirst,concurrent] = bridgeFailures;
  const legacyNotice = (failure: typeof legacyFirst, userId: string) =>
    audioFailureEventRow(userId,{id:failure.job.id,failedAt:failure.at});
  const legacyDeliver = (failure: typeof legacyFirst,db: PrismaClient) =>
    notifyAudioJobFailures([{id:failure.job.id,failedAt:failure.at}],db);
  assert.equal(await legacyDeliver(legacyFirst,first),true);
  const preservedId = legacyNotice(legacyFirst,adminIds[0]).id;
  await observer.query('UPDATE public.notifications SET is_read=true WHERE id=$1',[preservedId]);
  const preserved = (await noticeRows()).find(row=>row.id===preservedId);
  assert.equal(preserved?.is_read,true);
  console.log('CI legacy bridge: historical notice and read state prepared.');
  assert.deepEqual(await bridge(second,1),[legacyFirst.eventId]);
  assert.equal((await noticeRows()).length,bridgeBase.length+2);
  assert.deepEqual((await noticeRows()).find(row=>row.id===preservedId),preserved);

  console.log('CI legacy bridge: legacy-first replay verified.');
  assert.deepEqual(await bridge(first,1),[bridgeFirst.eventId]);
  assert.equal(await legacyDeliver(bridgeFirst,second),true);
  assert.equal((await noticeRows()).length,bridgeBase.length+4);
  console.log('CI legacy bridge: outbox-first replay verified.');
  const concurrentResults = await Promise.all([bridge(first,1),legacyDeliver(concurrent,second)]);
  assert.deepEqual(concurrentResults,[[concurrent.eventId],true]);
  const bridged = await noticeRows();
  assert.equal(bridged.length,bridgeBase.length+6);
  for(const item of bridgeFailures) {
    for(const admin of adminIds) {
      assert.ok(bridged.some(row=>row.id===legacyNotice(item,admin).id));
      assert.ok(!bridged.some(row=>row.id===ciOutboxNotice(database,item.eventId,admin).id));
    }
  }
  assert.deepEqual(await bridge(first),[]);
  assert.deepEqual(await noticeRows(),bridged);

  console.log('CI legacy bridge: concurrent replay verified.');
  // A later transition at the same legacy timestamp is fundamentally
  // ambiguous even when the first event has already been acknowledged.
  await observer.query(
    "UPDATE public.roleplay_audio_jobs SET status='PROCESSING',attempts=5,locked_by='ci-bridge-owner',locked_at=now() WHERE id=$1",
    [legacyFirst.job.id]);
  assert.equal((await first.$transaction(tx=>recordRoleplayAudioFailureIfLeaseOwned(
    tx,legacyFirst.job,'ci-bridge-owner',new Error('Synthetic same timestamp'),legacyFirst.at)))?.shouldRetry,false);
  const ambiguous = await events();
  const collisions = ambiguous.filter(row=>row.job_id===legacyFirst.job.id);
  assert.equal(collisions.length,2);
  const prior = collisions.find(row=>row.event_id===legacyFirst.eventId);
  const later = collisions.find(row=>row.event_id!==legacyFirst.eventId);
  assert.ok(prior?.delivered_at,'The original captured event must remain delivered');
  assert.ok(later,'A distinct captured event must exist');
  assert.equal(later.delivered_at,null,'The later captured event must remain pending');
  assert.equal(later.failed_at.getTime(),prior.failed_at.getTime());
  assert.ok(BigInt(later.event_id)>BigInt(prior.event_id));
  console.log('CI legacy bridge: same-timestamp events identified independently of display order.');
  await assert.rejects(bridge(second),/ambiguous legacy identity/);
  console.log('CI legacy bridge: ambiguous identity rejected.');
  assert.deepEqual(await events(),ambiguous);
  assert.deepEqual(await noticeRows(),bridged);
  console.log('CI legacy bridge verified: legacy-first, outbox-first, concurrent replay, preserved read state and ambiguous timestamp blocked.');

  // Install the activation fixture only after all previous protocol tests.
  // All writers in this rehearsal explicitly participate in the row lock.
  await observer.query(`
    CREATE TABLE ci_audio_outbox.activation (
      singleton boolean PRIMARY KEY CHECK(singleton),
      mode text NOT NULL CHECK(mode IN ('LEGACY','PAUSED','OUTBOX')),
      generation bigint NOT NULL CHECK(generation>0),
      irreversible boolean NOT NULL DEFAULT false,
      CHECK(NOT irreversible OR mode<>'LEGACY')
    );
    INSERT INTO ci_audio_outbox.activation VALUES(true,'LEGACY',1,false);
  `);
  const control = async () => (await observer.query(
    'SELECT mode,generation::text AS generation,irreversible FROM ci_audio_outbox.activation WHERE singleton=true'
  )).rows[0] as CiOutboxControl;
  const transition = (db:PrismaClient,expected:CiOutboxControl,next:CiOutboxMode) =>
    db.$transaction(tx=>changeCiOutboxMode(tx,database,expected,next),{maxWait:3000,timeout:10000});
  const legacy = await control();
  assert.deepEqual(legacy,{mode:'LEGACY',generation:'1',irreversible:false});
  const check = (db:PrismaClient,mode:'LEGACY'|'OUTBOX',generation:string) =>
    db.$transaction(tx=>acquireCiOutboxEmitter(tx,database,mode,generation));
  assert.equal(await check(first,'LEGACY','1'),true);
  assert.equal(await check(first,'OUTBOX','1'),false);
  assert.equal(await transition(second,legacy,'OUTBOX'),null);
  assert.deepEqual(await control(),legacy);

  // Hold a participating legacy emitter transaction while another connection
  // attempts to pause. The transition must time out rather than race it.
  await first.$transaction(async tx=>{
    assert.equal(await acquireCiOutboxEmitter(tx,database,'LEGACY','1'),true);
    assert.equal(await notifyAudioJobFailures([{id:legacyFirst.job.id,failedAt:legacyFirst.at}],tx),true);
    await assert.rejects(transition(second,legacy,'PAUSED'));
    assert.deepEqual(await control(),legacy);
    assert.deepEqual(await noticeRows(),bridged);
  },{timeout:15000});
  const paused = await transition(second,legacy,'PAUSED');
  assert.deepEqual(paused,{mode:'PAUSED',generation:'2',irreversible:false});
  assert.ok(paused);
  assert.equal(await check(first,'LEGACY','1'),false);
  assert.equal(await check(first,'OUTBOX','2'),false);
  assert.equal(await transition(second,legacy,'PAUSED'),null);
  // Reversal before native activation is permitted; the old generation is not.
  const resumed = await transition(first,paused,'LEGACY');
  assert.deepEqual(resumed,{mode:'LEGACY',generation:'3',irreversible:false});
  assert.ok(resumed);
  assert.equal(await check(second,'LEGACY','1'),false);
  assert.equal(await check(second,'LEGACY','3'),true);
  const pausedAgain = await transition(second,resumed,'PAUSED');
  assert.ok(pausedAgain);
  assert.deepEqual(pausedAgain,{mode:'PAUSED',generation:'4',irreversible:false});
  // An aborted activation must not persist a new generation.
  await assert.rejects(first.$transaction(async tx=>{
    assert.ok(await changeCiOutboxMode(tx,database,pausedAgain,'OUTBOX'));
    assert.deepEqual(await control(),pausedAgain);
    throw new Error('Synthetic activation rollback');
  }),/Synthetic activation rollback/);
  assert.deepEqual(await control(),pausedAgain);
  const active = await transition(second,pausedAgain,'OUTBOX');
  assert.deepEqual(active,{mode:'OUTBOX',generation:'5',irreversible:true});
  assert.ok(active);
  assert.equal(await check(first,'LEGACY','3'),false);
  assert.equal(await check(first,'OUTBOX','4'),false);
  const gatedDelivery = (db:PrismaClient,generation:string) => db.$transaction(async tx=>{
    if(!await acquireCiOutboxEmitter(tx,database,'OUTBOX',generation)) return [];
    return deliverCiAudioOutboxBatch(tx,database,1,'isolated-event');
  },{timeout:15000});
  assert.deepEqual(await gatedDelivery(first,'4'),[]);
  assert.deepEqual(await events(),ambiguous);
  assert.deepEqual(await noticeRows(),bridged);
  // Explicit fixture-only decision: the distinct later event was proven
  // pending above, so its native identity may be used after the cutover.
  assert.deepEqual(await gatedDelivery(second,'5'),[later.event_id]);
  const native = await noticeRows();
  assert.equal(native.length,bridged.length+2);
  for(const admin of adminIds)
    assert.ok(native.some(row=>row.id===ciOutboxNotice(database,later.event_id,admin).id));
  assert.deepEqual(native.filter(row=>!adminIds.some(admin=>row.id===ciOutboxNotice(database,later.event_id,admin).id)),bridged);
  const stop = await transition(first,active,'PAUSED');
  assert.deepEqual(stop,{mode:'PAUSED',generation:'6',irreversible:true});
  assert.ok(stop);
  assert.equal(await transition(second,stop,'LEGACY'),null);
  assert.deepEqual(await gatedDelivery(second,'5'),[]);
  assert.equal(await check(first,'LEGACY','6'),false);
  const restarted = await transition(second,stop,'OUTBOX');
  assert.deepEqual(restarted,{mode:'OUTBOX',generation:'7',irreversible:true});
  assert.deepEqual(await gatedDelivery(first,'5'),[]);
  assert.deepEqual(await gatedDelivery(first,'7'),[]);
  assert.deepEqual(await noticeRows(),native);
  console.log('CI activation fence verified: transaction drain, generation checks, pause, pre-activation reversal, atomic activation and native rollback refusal.');

  await exerciseCiOutboxPermissions(database,observer,first);



}
