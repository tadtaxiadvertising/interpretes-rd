// CI-only design prototype. Never install this trigger in production.
// Called only by the disposable lease harness after its existing assertions.
import assert from 'node:assert/strict';
import type { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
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
  const events = async () => (await observer.query(
    'SELECT event_id::text, job_id, failed_at, recorded_at, delivered_at FROM ci_audio_outbox.events ORDER BY event_id'
  )).rows;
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
}
