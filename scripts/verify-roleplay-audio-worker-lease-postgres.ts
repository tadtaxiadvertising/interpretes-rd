import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fork, spawnSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { convertAndStoreMp3WithStorage, type AudioConversionStorage } from '../src/lib/roleplay-audio-conversion';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import { executeReviewedMigrationTransaction } from './reviewed-migration-source';
import { persistConfirmedRoleplayAudio } from '../src/lib/roleplay-audio-enqueue';
import { claimRoleplayAudioJob, completeRoleplayAudioJobIfLeaseOwned, renewRoleplayAudioHeartbeat, markResponseProcessingIfLeaseOwned, recordRoleplayAudioFailureIfLeaseOwned, type ClaimedAudioJob } from '../src/lib/roleplay-audio-worker-lease';

/** Send signals only to our own forked fixture, never a supplied PID. */
async function exerciseSignalChild(
  database: string, owner: 'ci-signal-graceful' | 'ci-signal-crash',
  exercise: (child: ReturnType<typeof fork>, waitMessage: (message: string) => Promise<void>) => Promise<void>,
) {
  const child = fork(resolve('scripts/ci-audio-worker-signal-child.ts'), [], {
    execArgv: ['--import', 'tsx'],
    env: {
      CI: 'true', NODE_ENV: 'test', DATABASE_URL: process.env.DATABASE_URL,
      CI_AUDIO_SIGNAL_DATABASE: database, CI_AUDIO_SIGNAL_OWNER: owner,
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const messages: string[] = [];
  let failure = false;
  let exited: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  child.on('message', message => { if (typeof message === 'string') messages.push(message); });
  child.on('error', () => { failure = true; });
  child.once('exit', (code, signal) => { exited = { code, signal }; });
  const waitFor = async (condition: () => boolean, allowExit = false) => {
    const until = performance.now() + 15000;
    while (!condition()) {
      if (failure || (!allowExit && exited) || performance.now() >= until)
        throw new Error('Signal fixture did not reach expected state');
      await delay(25);
    }
  };
  try {
    await waitFor(() => messages.includes('claimed'));
    await exercise(child, message => waitFor(() => messages.includes(message)));
    await waitFor(() => exited !== undefined, true);
    assert.deepEqual(exited, owner === 'ci-signal-graceful'
      ? { code: 0, signal: null } : { code: null, signal: 'SIGKILL' });
    if (owner === 'ci-signal-graceful') {
      assert.equal(messages.filter(message => message === 'claimed').length, 1);
      assert.ok(messages.includes('completed'));
    } else assert.ok(!messages.includes('completed'));
  } finally {
    if (!exited && child.pid !== undefined) {
      child.kill('SIGKILL');
      await waitFor(() => exited !== undefined, true);
    }
  }
}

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
    // Real OS signals on a fixture child using the same cycle and lease
    // helpers. Conversion is an IPC gate; no Storage or audio is accessed.
    await observer.query(`
      INSERT INTO public.roleplay_scenarios VALUES ('ci-signal-first'), ('ci-signal-second');
      INSERT INTO public.roleplay_responses (id, scenario_id, source_audio_path) VALUES
        ('ci-signal-response-first','ci-signal-first','ci/signal-first.webm'),
        ('ci-signal-response-second','ci-signal-second','ci/signal-second.webm');
    `);
    await enqueue('ci-signal-job-first', 'ci-signal-first', 'ci/signal-first.webm');
    await enqueue('ci-signal-job-second', 'ci-signal-second', 'ci/signal-second.webm');
    await observer.query("UPDATE public.roleplay_audio_jobs SET available_at=now()-interval '1 minute' WHERE id='ci-signal-job-first'");
    const signalState = async (id: string) => (await observer.query(
      'SELECT j.status::text, j.attempts, j.locked_by, j.locked_at, r.audio_status::text, r.processed_audio_path FROM public.roleplay_audio_jobs j JOIN public.roleplay_responses r ON r.scenario_id=j.scenario_id WHERE j.id=$1', [id],
    )).rows[0];
    await exerciseSignalChild(name, 'ci-signal-graceful', async (child, waitMessage) => {
      assert.equal((await signalState('ci-signal-job-first')).locked_by, 'ci-signal-graceful');
      assert.equal(child.kill('SIGTERM'), true);
      await waitMessage('stopping');
      assert.equal((await signalState('ci-signal-job-first')).status, 'PROCESSING');
      await new Promise<void>((resolve, reject) => child.send('release', error => error ? reject(error) : resolve()));
    });
    const drained = await signalState('ci-signal-job-first');
    assert.equal(drained.status, 'COMPLETED');
    assert.equal(drained.audio_status, 'READY');
    assert.equal(drained.locked_by, null);
    assert.equal(drained.locked_at, null);
    assert.equal(drained.processed_audio_path, 'ci/signal-graceful.mp3');
    assert.equal(drained.attempts, 1);
    assert.equal((await signalState('ci-signal-job-second')).status, 'PENDING');
    assert.equal((await signalState('ci-signal-job-second')).attempts, 0);

    await exerciseSignalChild(name, 'ci-signal-crash', async child => {
      assert.equal((await signalState('ci-signal-job-second')).locked_by, 'ci-signal-crash');
      assert.equal(child.kill('SIGKILL'), true);
    });
    const crashed = await signalState('ci-signal-job-second');
    assert.equal(crashed.status, 'PROCESSING');
    assert.equal(crashed.attempts, 1);
    assert.equal(crashed.processed_audio_path, null);
    assert.equal(await claim(second, 'ci-signal-recovery'), null);
    // Age only the synthetic row, rather than changing production policy
    // or waiting for the five-minute lease to elapse.
    await observer.query("UPDATE public.roleplay_audio_jobs SET locked_at=now()-interval '6 minutes' WHERE id='ci-signal-job-second'");
    const recovered = await claim(second, 'ci-signal-recovery');
    assert.ok(recovered);
    assert.equal(recovered.id, 'ci-signal-job-second');
    assert.equal(recovered.attempts, 2);
    assert.equal(await first.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, recovered, 'ci-signal-crash', 'ci/signal-stale.mp3')), false);
    assert.equal(await second.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, recovered, 'ci-signal-recovery', 'ci/signal-recovered.mp3')), true);
    const finalRecovery = await signalState('ci-signal-job-second');
    assert.equal(finalRecovery.status, 'COMPLETED');
    assert.equal(finalRecovery.audio_status, 'READY');
    assert.equal(finalRecovery.processed_audio_path, 'ci/signal-recovered.mp3');
    assert.equal(finalRecovery.locked_by, null);
    assert.equal(finalRecovery.locked_at, null);
    assert.deepEqual(await signalState('ci-signal-job-first'), drained);

    // Exercise the actual frontend persistence helper and consumer lease
    // functions with independent clients, not a hand-written producer INSERT.
    await observer.query(`
      ALTER TABLE public.roleplay_responses
        ADD COLUMN source_audio_url text,
        ADD COLUMN processed_audio_url text,
        ADD COLUMN duration_sec integer,
        ADD COLUMN "selfScore" jsonb,
        ADD COLUMN self_notes text,
        ADD COLUMN submitted_at timestamp(3),
        ADD COLUMN created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
      INSERT INTO public.roleplay_scenarios VALUES
        ('ci-producer-webm'), ('ci-producer-mp3'),
        ('ci-producer-abort'), ('ci-producer-conflict');
    `);
    const producerInput = (scenarioId: string, sourceAudioPath: string) => ({
      sessionId: 'ci-session', scenarioId, sourceAudioPath,
      sourceAudioUrl: 'https://fixture.invalid/synthetic-recording',
      durationSec: 12,
    });
    const producerState = async (scenarioId: string) => (await observer.query(
      'SELECT r.audio_status::text, r.source_audio_path, r.processed_audio_path, r.duration_sec, j.id AS job_id, j.status::text, j.attempts FROM public.roleplay_responses r LEFT JOIN public.roleplay_audio_jobs j ON j.scenario_id=r.scenario_id WHERE r.scenario_id=$1', [scenarioId],
    )).rows[0];
    const webm = producerInput('ci-producer-webm', 'ci/producer.webm');
    await first.$transaction(async tx => {
      await persistConfirmedRoleplayAudio(tx, webm);
      assert.equal(await producerState(webm.scenarioId), undefined);
      assert.equal(await claim(second, 'ci-producer-worker'), null);
    }, { timeout: 15000 });
    const pending = await producerState(webm.scenarioId);
    assert.equal(pending.audio_status, 'UPLOADED');
    assert.equal(pending.status, 'PENDING');
    assert.equal(pending.attempts, 0);
    assert.equal(pending.duration_sec, 12);
    assert.equal(pending.source_audio_path, webm.sourceAudioPath);
    const produced = await claim(second, 'ci-producer-worker');
    assert.ok(produced);
    assert.equal(produced.id, pending.job_id);
    assert.equal(produced.sessionId, webm.sessionId);
    assert.equal(produced.scenarioId, webm.scenarioId);
    assert.equal(produced.sourceAudioPath, webm.sourceAudioPath);
    // Generate synthetic audio using the installed FFmpeg, never a recording.
    assert.ok(ffmpegPath);
    const generated = spawnSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi',
      '-i', 'sine=frequency=440:duration=0.3', '-c:a', 'libopus', '-f', 'webm', 'pipe:1',
    ], { timeout: 15000, maxBuffer: 1024 * 1024 });
    assert.equal(generated.status, 0);
    assert.ok(generated.stdout.length > 0);
    const objects = new Map<string, Buffer>([[webm.sourceAudioPath, generated.stdout]]);
    let loseUploadAck = false;
    const storage: AudioConversionStorage = {
      async download(path) {
        const bytes = objects.get(path);
        return bytes ? { data: new Blob([new Uint8Array(bytes)]), error: null }
          : { data: null, error: new Error('Synthetic missing object') };
      },
      async upload(path, bytes, options) {
        assert.deepEqual(options, { contentType: 'audio/mpeg', upsert: false });
        assert.ok(!objects.has(path));
        assert.ok(bytes.length > 0);
        objects.set(path, Buffer.from(bytes));
        return { error: loseUploadAck ? new Error('Synthetic lost acknowledgement') : null };
      },
    };
    const verifyMp3 = (path: string) => {
      const bytes = objects.get(path);
      assert.ok(bytes);
      const decoded = spawnSync(ffmpegPath!, [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'mp3', '-i', 'pipe:0', '-f', 'null', '-',
      ], { input: bytes, timeout: 15000, maxBuffer: 1024 * 1024 });
      assert.equal(decoded.status, 0);
    };
    const prepare = (db: PrismaClient, job: ClaimedAudioJob, owner: string) => db.$transaction(tx =>
      markResponseProcessingIfLeaseOwned({
        renewOwnedLease: async () => (await tx.roleplayAudioJob.updateMany({
          where: { id: job.id, status: 'PROCESSING', lockedBy: owner },
          data: { lockedAt: new Date() },
        })).count === 1,
        markResponseProcessing: async () => (await tx.roleplayResponse.updateMany({
          where: { scenarioId: job.scenarioId, sourceAudioPath: job.sourceAudioPath },
          data: { audioStatus: 'PROCESSING', processingError: null },
        })).count,
      }));
    assert.equal(await prepare(second, produced, 'ci-producer-worker'), true);
    const convertedPath = await convertAndStoreMp3WithStorage(produced.sourceAudioPath, () => storage);
    assert.match(convertedPath, /^ci\/producer\.[a-f0-9-]{36}\.mp3$/);
    verifyMp3(convertedPath);
    const beforePublish = await producerState(webm.scenarioId);
    assert.equal(beforePublish.status, 'PROCESSING');
    assert.equal(beforePublish.audio_status, 'PROCESSING');
    assert.equal(beforePublish.processed_audio_path, null);
    assert.equal(await second.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, produced, 'ci-producer-worker', convertedPath)), true);
    const ready = await producerState(webm.scenarioId);
    assert.equal(ready.status, 'COMPLETED');
    assert.equal(ready.audio_status, 'READY');
    assert.equal(ready.processed_audio_path, convertedPath);
    assert.equal(ready.attempts, 1);
    const mp3 = producerInput('ci-producer-mp3', 'ci/producer.mp3');
    await first.$transaction(tx => persistConfirmedRoleplayAudio(tx, mp3));
    const direct = await producerState(mp3.scenarioId);
    assert.equal(direct.audio_status, 'READY');
    assert.equal(direct.job_id, null);
    const aborted = producerInput('ci-producer-abort', 'ci/producer-abort.webm');
    await assert.rejects(first.$transaction(async tx => {
      await persistConfirmedRoleplayAudio(tx, aborted);
      throw new Error('Synthetic later session update failure');
    }), /Synthetic later session update failure/);
    assert.equal(await producerState(aborted.scenarioId), undefined);
    assert.equal((await observer.query('SELECT count(*)::int AS n FROM public.roleplay_audio_jobs WHERE scenario_id=$1', [aborted.scenarioId])).rows[0]?.n, 0);
    // Job source uniqueness must roll back the response inserted immediately
    // before the failed job creation, even if the response scenario differs.
    const conflicting = producerInput('ci-producer-conflict', webm.sourceAudioPath);
    await assert.rejects(first.$transaction(tx => persistConfirmedRoleplayAudio(tx, conflicting)));
    assert.equal(await producerState(conflicting.scenarioId), undefined);
    assert.equal(await claim(second, 'ci-producer-worker'), null);
    assert.deepEqual(await producerState(webm.scenarioId), ready);
    // A successful remote write with a lost acknowledgement must not publish
    // READY. A new lease uses a distinct immutable object and fences the old.
    await observer.query("INSERT INTO public.roleplay_scenarios VALUES ('ci-producer-lost-ack')");
    const lost = producerInput('ci-producer-lost-ack', 'ci/producer-lost-ack.webm');
    objects.set(lost.sourceAudioPath, generated.stdout);
    await first.$transaction(tx => persistConfirmedRoleplayAudio(tx, lost));
    const oldAttempt = await claim(first, 'ci-conversion-old');
    assert.ok(oldAttempt);
    assert.equal(oldAttempt.sourceAudioPath, lost.sourceAudioPath);
    assert.equal(await prepare(first, oldAttempt, 'ci-conversion-old'), true);
    loseUploadAck = true;
    await assert.rejects(convertAndStoreMp3WithStorage(oldAttempt.sourceAudioPath, () => storage),
      /Failed to upload MP3: StorageError/);
    const oldPaths = [...objects.keys()].filter(path => path.startsWith('ci/producer-lost-ack.') && path.endsWith('.mp3'));
    assert.equal(oldPaths.length, 1);
    verifyMp3(oldPaths[0]);
    const uncertain = await producerState(lost.scenarioId);
    assert.equal(uncertain.status, 'PROCESSING');
    assert.equal(uncertain.audio_status, 'PROCESSING');
    assert.equal(uncertain.processed_audio_path, null);
    assert.equal(await claim(second, 'ci-conversion-new'), null);
    await observer.query("UPDATE public.roleplay_audio_jobs SET locked_at=now()-interval '6 minutes' WHERE id=$1", [oldAttempt.id]);
    const newAttempt = await claim(second, 'ci-conversion-new');
    assert.ok(newAttempt);
    assert.equal(newAttempt.id, oldAttempt.id);
    assert.equal(newAttempt.attempts, 2);
    assert.equal(await prepare(second, newAttempt, 'ci-conversion-new'), true);
    loseUploadAck = false;
    const newPath = await convertAndStoreMp3WithStorage(newAttempt.sourceAudioPath, () => storage);
    assert.notEqual(newPath, oldPaths[0]);
    verifyMp3(newPath);
    assert.equal(await first.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, oldAttempt, 'ci-conversion-old', oldPaths[0])), false);
    assert.equal((await producerState(lost.scenarioId)).processed_audio_path, null);
    assert.equal(await second.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, newAttempt, 'ci-conversion-new', newPath)), true);
    const final = await producerState(lost.scenarioId);
    assert.equal(final.status, 'COMPLETED');
    assert.equal(final.audio_status, 'READY');
    assert.equal(final.processed_audio_path, newPath);
    assert.equal(final.attempts, 2);
    assert.ok(objects.has(oldPaths[0]) && objects.has(newPath) && objects.has(lost.sourceAudioPath));
    assert.deepEqual(await producerState(webm.scenarioId), ready);
    assert.equal(await claim(second, 'ci-conversion-new'), null);
    console.log('Real FFmpeg conversion and transactional publication verified with synthetic storage: valid MP3, lost acknowledgement, distinct retry object and stale lease fencing.');

    // Exercise the worker's real failure transaction, including a retry
    // claimed by the same process ID (attempt fencing), and terminal failure.
    await observer.query("INSERT INTO public.roleplay_scenarios VALUES ('ci-failure-retry')");
    const retryInput = producerInput('ci-failure-retry', 'ci/failure-retry.webm');
    await first.$transaction(tx => persistConfirmedRoleplayAudio(tx, retryInput));
    const retryState = async () => (await observer.query(
      'SELECT j.id, j.status::text, j.attempts, j.max_attempts, j.available_at, j.locked_by, j.locked_at, j.last_error, r.audio_status::text, r.processing_error, r.source_audio_path, r.processed_audio_path FROM public.roleplay_audio_jobs j JOIN public.roleplay_responses r ON r.scenario_id=j.scenario_id WHERE j.scenario_id=$1',
      [retryInput.scenarioId],
    )).rows[0];
    const owner = 'ci-retry-owner';
    const failure = (db: PrismaClient, job: ClaimedAudioJob, worker: string, error: unknown, at: Date) =>
      db.$transaction(tx => recordRoleplayAudioFailureIfLeaseOwned(tx, job, worker, error, at));
    const expectedDelays = [15, 30, 60, 120, 240];
    let earlier: ClaimedAudioJob | null = null;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const job = await claim(first, owner);
      assert.ok(job);
      assert.equal(job.scenarioId, retryInput.scenarioId);
      assert.equal(job.attempts, attempt);
      assert.equal(job.maxAttempts, 5);
      assert.equal(await prepare(first, job, owner), true);
      const beforeFailure = await retryState();
      const failedAt = new Date();
      const privateError = new Error('Failed to upload MP3: fixture-private-provider-detail');
      assert.equal(await failure(second, job, 'ci-foreign-owner', privateError, failedAt), null);
      if (earlier) assert.equal(await failure(first, earlier, owner, privateError, failedAt), null);
      assert.deepEqual(await retryState(), beforeFailure);
      if (attempt === 2) {
        await assert.rejects(first.$transaction(async tx => {
          await recordRoleplayAudioFailureIfLeaseOwned(tx, job, owner, privateError, failedAt);
          throw new Error('Synthetic failure transaction rollback');
        }), /Synthetic failure transaction rollback/);
        assert.deepEqual(await retryState(), beforeFailure);
      }
      const outcome = await failure(first, job, owner, privateError, failedAt);
      assert.deepEqual(outcome, {
        shouldRetry: attempt < 5, backoffSeconds: expectedDelays[attempt - 1],
        message: 'Failed to upload processed audio',
      });
      const after = await retryState();
      assert.equal(after.attempts, attempt);
      assert.equal(after.status, attempt < 5 ? 'PENDING' : 'FAILED');
      assert.equal(after.audio_status, attempt < 5 ? 'PROCESSING' : 'FAILED');
      assert.equal(after.last_error, 'Failed to upload processed audio');
      assert.equal(after.processing_error, attempt < 5 ? null : 'Failed to upload processed audio');
      assert.equal(after.locked_by, null);
      assert.equal(after.locked_at, null);
      assert.equal(after.source_audio_path, retryInput.sourceAudioPath);
      assert.equal(after.processed_audio_path, null);
      assert.equal(await failure(first, job, owner, privateError, failedAt), null);
      assert.deepEqual(await retryState(), after);
      assert.equal(await claim(second, 'ci-retry-observer'), null);
      if (attempt < 5) {
        assert.equal(after.available_at.getTime(), failedAt.getTime() + expectedDelays[attempt - 1] * 1000);
        // Advance only this disposable fixture; do not sleep through backoff.
        await observer.query("UPDATE public.roleplay_audio_jobs SET available_at=now()-interval '1 second' WHERE id=$1", [job.id]);
      }
      earlier = job;
    }
    assert.equal((await retryState()).status, 'FAILED');
    assert.equal(await claim(second, owner), null);
    assert.deepEqual(await producerState(webm.scenarioId), ready);
    assert.deepEqual(await producerState(lost.scenarioId), final);
    console.log('Worker failure transaction verified: real retry backoff, attempt and owner fencing, rollback, redacted errors, terminal failure and no further claim.');

    console.log('Frontend audio producer and worker consumer verified on isolated PostgreSQL: commit visibility, WebM handoff, direct MP3, rollback and duplicate source fencing.');

    console.log('Isolated audio worker leases verified: unique source, SKIP LOCKED, bounded heartbeat rollback, stale reclaim, fenced and repeated completion, missing response rollback, exhausted claim exclusion, real SIGTERM drain and SIGKILL recovery.');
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
