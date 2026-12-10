import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import { executeReviewedMigrationTransaction } from './reviewed-migration-source';
import { claimRoleplayAudioJob, completeRoleplayAudioJobIfLeaseOwned, renewRoleplayAudioHeartbeat } from '../src/lib/roleplay-audio-worker-lease';

async function main() {
  const target = readRoleplayCreationCiTarget(process.env);
  const name = 'rp_worker_ci_' + randomBytes(6).toString('hex');
  const admin = new Client(target);
  const config = { ...target, database: name };
  const observer = new Client(config);
  const clients: PrismaClient[] = [];
  let created = false;
  try {
    await admin.connect();
    await admin.query('CREATE DATABASE "' + name + '" TEMPLATE template0');
    created = true;
    await observer.connect();
    assert.equal((await observer.query('SELECT current_database() AS name')).rows[0]?.name, name);
    await observer.query(`
      CREATE TABLE public.roleplay_sessions (id text PRIMARY KEY);
      CREATE TABLE public.roleplay_scenarios (id text PRIMARY KEY);
      CREATE TYPE public."AudioStatus" AS ENUM ('UPLOADED','PROCESSING','READY','FAILED');
      CREATE TABLE public.roleplay_responses (
        id text PRIMARY KEY,
        scenario_id text UNIQUE NOT NULL REFERENCES public.roleplay_scenarios(id),
        source_audio_path text,
        processed_audio_path text,
        audio_status public."AudioStatus" NOT NULL DEFAULT 'UPLOADED',
        processing_error text
      );
      INSERT INTO public.roleplay_sessions VALUES ('ci-session');
      INSERT INTO public.roleplay_scenarios VALUES ('ci-scenario'), ('ci-missing');
      INSERT INTO public.roleplay_responses (id, scenario_id, source_audio_path)
        VALUES ('ci-response', 'ci-scenario', 'ci/source.webm');
    `);
    const path = 'prisma/migrations/20261108143000_roleplay_audio_job_queue/migration.sql';
    await executeReviewedMigrationTransaction(observer, path, await readFile(path, 'utf8'));
    const enqueue = (id: string, scenario: string, source: string) => observer.query(`
      INSERT INTO public.roleplay_audio_jobs
        (id, session_id, scenario_id, source_audio_path, updated_at)
      VALUES ($1, 'ci-session', $2, $3, now())
    `, [id, scenario, source]);
    await enqueue('ci-job', 'ci-scenario', 'ci/source.webm');
    await assert.rejects(enqueue('ci-duplicate', 'ci-scenario', 'ci/source.webm'), { code: '23505' });

    for (let i = 0; i < 2; i++) {
      clients.push(new PrismaClient({ adapter: new PrismaPg({ ...config, max: 2 }) }));
    }
    const [first, second] = clients;
    const claim = (db: PrismaClient, worker: string) => claimRoleplayAudioJob(db, worker, 5);
    const state = async () => (await observer.query(`
      SELECT j.status::text, j.attempts, j.locked_by, j.locked_at, j.completed_at,
        r.audio_status::text, r.processed_audio_path
      FROM public.roleplay_audio_jobs j
      LEFT JOIN public.roleplay_responses r ON r.scenario_id = j.scenario_id
      WHERE j.id = 'ci-job'
    `)).rows[0];
    // The second real client must skip the first client's uncommitted row.
    const initial = await first.$transaction(async tx => {
      const job = await claimRoleplayAudioJob(tx, 'ci-worker-old', 5);
      assert.ok(job);
      assert.equal(job.attempts, 1);
      assert.equal(await claim(second, 'ci-worker-new'), null);
      return job;
    }, { timeout: 15000 });
    assert.equal(await claim(second, 'ci-worker-new'), null);
    assert.equal((await state()).locked_by, 'ci-worker-old');

    // Hold the actual queue row in another transaction until the renewal
    // rejects. No artificial timer or Promise.race can fake this rollback.
    const beforeBlockedRenewal = await state();
    await observer.query('BEGIN');
    try {
      await observer.query("SELECT id FROM public.roleplay_audio_jobs WHERE id='ci-job' FOR UPDATE");
      await assert.rejects(renewRoleplayAudioHeartbeat(first, initial, 'ci-worker-old'));
    } finally {
      await observer.query('ROLLBACK');
    }
    assert.deepEqual(await state(), beforeBlockedRenewal);
    // The same worker and client can renew after rollback; a foreign owner
    // cannot. Verify the timed-out statement did not leave a queued update.
    assert.equal(await renewRoleplayAudioHeartbeat(first, initial, 'ci-worker-old'), true);
    assert.equal((await state()).locked_by, 'ci-worker-old');
    const afterRenewal = await state();
    assert.equal(await renewRoleplayAudioHeartbeat(second, initial, 'ci-worker-new'), false);
    assert.deepEqual(await state(), afterRenewal);
    // Transaction-local settings must not affect subsequent transactions.
    await first.$transaction(async tx => {
      const settings = await tx.$queryRaw<Array<{ lock: string; statement: string }>>`
        SELECT current_setting('lock_timeout') AS lock, current_setting('statement_timeout') AS statement
      `;
      assert.equal(settings[0]?.lock, '0');
      assert.notEqual(settings[0]?.statement, '5s');
    });

    // Advance only the disposable fixture's lease timestamp, without sleeping.
    await observer.query("UPDATE public.roleplay_audio_jobs SET locked_at = now() - interval '6 minutes' WHERE id = 'ci-job'");
    const reclaimed = await claim(second, 'ci-worker-new');
    assert.ok(reclaimed);
    assert.equal(reclaimed.id, initial.id);
    assert.equal(reclaimed.attempts, 2);
    assert.equal((await state()).locked_by, 'ci-worker-new');
    const beforeStale = await state();
    assert.equal(await first.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, initial, 'ci-worker-old', 'ci/source.old.mp3')), false);
    assert.deepEqual(await state(), beforeStale);
    assert.equal(await second.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, reclaimed, 'ci-worker-new', 'ci/source.new.mp3')), true);
    const finished = await state();
    assert.equal(finished.status, 'COMPLETED');
    assert.equal(finished.attempts, 2);
    assert.equal(finished.locked_by, null);
    assert.equal(finished.locked_at, null);
    assert.ok(finished.completed_at);
    assert.equal(finished.audio_status, 'READY');
    assert.equal(finished.processed_audio_path, 'ci/source.new.mp3');
    assert.equal(await first.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, initial, 'ci-worker-old', 'ci/source.old.mp3')), false);
    assert.equal(await second.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, reclaimed, 'ci-worker-new', 'ci/source.duplicate.mp3')), false);
    assert.deepEqual(await state(), finished);

    // If the response is missing, the actual completion helper must throw and
    // its transaction must roll the job update back, not leave COMPLETED.
    await enqueue('ci-missing-job', 'ci-missing', 'ci/missing.webm');
    const missing = await claim(first, 'ci-worker-old');
    assert.ok(missing);
    const missingState = async () => (await observer.query(
      "SELECT status::text, attempts, locked_by, locked_at, completed_at FROM public.roleplay_audio_jobs WHERE id='ci-missing-job'",
    )).rows[0];
    const beforeMissing = await missingState();
    await assert.rejects(first.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, missing, 'ci-worker-old', 'ci/missing.mp3')),
    /source response disappeared/);
    assert.deepEqual(await missingState(), beforeMissing);
    await observer.query("UPDATE public.roleplay_audio_jobs SET locked_at=now()-interval '6 minutes', attempts=max_attempts WHERE id='ci-missing-job'");
    assert.equal(await claim(second, 'ci-worker-new'), null);
    assert.equal((await missingState()).status, 'PROCESSING');
    assert.deepEqual(await state(), finished);
    console.log('Isolated audio worker leases verified: unique source, SKIP LOCKED, bounded heartbeat rollback, stale reclaim, fenced and repeated completion, missing response rollback, exhausted claim exclusion.');
  } finally {
    await Promise.allSettled(clients.map(client => client.$disconnect()));
    await observer.end().catch(() => undefined);
    try { if (created) await admin.query('DROP DATABASE "' + name + '"'); }
    finally { await admin.end(); }
  }
}
void main().catch(() => {
  console.error('Isolated audio worker lease verification failed.');
  process.exitCode = 1;
});
