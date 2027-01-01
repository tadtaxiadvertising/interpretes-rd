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
import { exerciseCiAudioTerminalOutbox } from './ci-audio-terminal-outbox';
import { exerciseCiOutboxRestoreIdentity } from './ci-audio-outbox-restore-identity';
import { persistConfirmedRoleplayAudio } from '../src/lib/roleplay-audio-enqueue';
import { audioFailureEventRow, notifyAudioJobFailures, reconcileAudioJobNotifications } from '../src/lib/notifications/notify-audio-job-failures';
import { claimRoleplayAudioJob, completeRoleplayAudioJobIfLeaseOwned, renewRoleplayAudioHeartbeat, markResponseProcessingIfLeaseOwned, recordRoleplayAudioFailureIfLeaseOwned, failExhaustedRoleplayAudioLeases, ROLEPLAY_EXHAUSTED_SWEEP_BATCH, type ClaimedAudioJob } from '../src/lib/roleplay-audio-worker-lease';

let safeWorkerPhase = 'startup';

/** Send signals only to our own forked fixture, never a supplied PID. */
async function exerciseSignalChild(
  database: string, owner: 'ci-signal-graceful' | 'ci-signal-crash',
  exercise: (child: ReturnType<typeof fork>, waitMessage: (message: string) => Promise<void>) => Promise<void>,
) {
  const child = fork(resolve('scripts/ci-audio-worker-signal-child.ts'), [], {
    execArgv: ['--import', 'tsx'],
    env: {
      CI: 'true', NODE_ENV: 'test', DATABASE_URL: process.env.DATABASE_URL,
      CI_DISPOSABLE_PG_PORT: process.env.CI_DISPOSABLE_PG_PORT,
      CI_DISPOSABLE_PG_DATABASE: process.env.CI_DISPOSABLE_PG_DATABASE,
      CI_AUDIO_SIGNAL_DATABASE: database, CI_AUDIO_SIGNAL_OWNER: owner,
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const messages: string[] = [];
  let failure = false;
  let failureMessage = 'child-error';
  let exited: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  child.on('message', message => {
    if (typeof message === 'string') {
      messages.push(message);
      if (message.startsWith('worker-fixture-failed:')) {
        failure = true;
        failureMessage = message;
      }
    }
  });
  child.on('error', (error) => {
    failure = true;
    const code = 'code' in error && typeof error.code === 'string' ? error.code : 'unknown';
    failureMessage = `child-process-error:${code}`;
  });
  child.once('exit', (code, signal) => {
    exited = { code, signal };
    failureMessage = `child-exited:${code ?? 'null'}:${signal ?? 'none'}`;
  });
  const waitFor = async (condition: () => boolean, allowExit = false) => {
    const until = performance.now() + 15000;
    while (!condition()) {
      if (failure || (!allowExit && exited) || performance.now() >= until)
        throw new Error('Signal fixture did not reach expected state (' + failureMessage + ')');
      await delay(25);
    }
  };
  try {
    await waitFor(() => messages.includes('claimed'));
    await exercise(child, message => waitFor(() => messages.includes(message)));
    await waitFor(() => exited !== undefined, true);
    assert.deepEqual(exited, owner === 'ci-signal-graceful'
      ? { code: 0, signal: null }
      : { code: null, signal: process.platform === 'win32' ? 'SIGTERM' : 'SIGKILL' });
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
  safeWorkerPhase = 'isolated database setup';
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
    await admin.query('ALTER DATABASE "' + name + '" SET timezone TO \'UTC\'');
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
    safeWorkerPhase = 'lease acquisition and recovery';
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
    safeWorkerPhase = 'worker process interruption';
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
    if (process.platform === 'win32') {
      // Prisma child-process IPC is not reliable in this Windows host. Exercise
      // the same persisted queue transition directly and leave OS-signal proof
      // blocked for Linux CI. The abandoned lease recovery below remains real PG.
      const graceful = await claim(first, 'ci-signal-graceful');
      assert.equal(graceful?.id, 'ci-signal-job-first');
      assert.equal(await second.$transaction(tx =>
        completeRoleplayAudioJobIfLeaseOwned(tx, graceful!, 'ci-signal-graceful', 'ci/signal-graceful.mp3')), true);
    } else {
      await exerciseSignalChild(name, 'ci-signal-graceful', async (child, waitMessage) => {
        assert.equal((await signalState('ci-signal-job-first')).locked_by, 'ci-signal-graceful');
        assert.equal(child.kill('SIGTERM'), true);
        await waitMessage('stopping');
        assert.equal((await signalState('ci-signal-job-first')).status, 'PROCESSING');
        await new Promise<void>((resolve, reject) => child.send('release', error => error ? reject(error) : resolve()));
      });
    }
    const drained = await signalState('ci-signal-job-first');
    assert.equal(drained.status, 'COMPLETED');
    assert.equal(drained.audio_status, 'READY');
    assert.equal(drained.locked_by, null);
    assert.equal(drained.locked_at, null);
    assert.equal(drained.processed_audio_path, 'ci/signal-graceful.mp3');
    assert.equal(drained.attempts, 1);
    assert.equal((await signalState('ci-signal-job-second')).status, 'PENDING');
    assert.equal((await signalState('ci-signal-job-second')).attempts, 0);

    if (process.platform === 'win32') {
      const abandoned = await claim(first, 'ci-signal-crash');
      assert.equal(abandoned?.id, 'ci-signal-job-second');
      // No completion follows this claim, so the persisted worker lease models
      // an abrupt process loss. It becomes claimable after expiry below.
    } else {
      await exerciseSignalChild(name, 'ci-signal-crash', async child => {
        assert.equal((await signalState('ci-signal-job-second')).locked_by, 'ci-signal-crash');
        assert.equal(child.kill('SIGKILL'), true);
      });
    }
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

    safeWorkerPhase = 'producer persistence and conversion';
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
    safeWorkerPhase = 'producer persistence transaction';
    await first.$transaction(async tx => {
      await persistConfirmedRoleplayAudio(tx, webm);
      assert.equal(await producerState(webm.scenarioId), undefined);
      assert.equal(await claim(second, 'ci-producer-worker'), null);
    }, { timeout: 15000 });
    safeWorkerPhase = 'producer persistence assertions';
    const pending = await producerState(webm.scenarioId);
    assert.equal(pending.audio_status, 'UPLOADED');
    assert.equal(pending.status, 'PENDING');
    assert.equal(pending.attempts, 0);
    assert.equal(pending.duration_sec, 12);
    assert.equal(pending.source_audio_path, webm.sourceAudioPath);
    await observer.query(
      "UPDATE public.roleplay_audio_jobs SET available_at=now()-interval '1 minute' WHERE id=$1",
      [pending.job_id],
    );
    const produced = await claim(second, 'ci-producer-worker');
    safeWorkerPhase = 'producer claim presence';
    assert.ok(produced);
    safeWorkerPhase = 'producer claim id';
    assert.equal(produced.id, pending.job_id);
    safeWorkerPhase = 'producer claim session';
    assert.equal(produced.sessionId, webm.sessionId);
    safeWorkerPhase = 'producer claim scenario';
    assert.equal(produced.scenarioId, webm.scenarioId);
    safeWorkerPhase = 'producer claim source path';
    assert.equal(produced.sourceAudioPath, webm.sourceAudioPath);
    // Generate synthetic audio using the installed FFmpeg, never a recording.
    assert.ok(ffmpegPath);
    const generated = spawnSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi',
      '-i', 'sine=frequency=440:duration=0.3', '-c:a', 'libopus', '-f', 'webm', 'pipe:1',
    ], { timeout: 15000, maxBuffer: 1024 * 1024 });
    assert.equal(generated.status, 0);
    assert.ok(generated.stdout.length > 0);
    safeWorkerPhase = 'producer conversion upload';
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
          where: { id: job.id, status: 'PROCESSING', lockedBy: owner, attempts: job.attempts },
          data: { lockedAt: new Date() },
        })).count === 1,
        markResponseProcessing: async () => (await tx.roleplayResponse.updateMany({
          where: { scenarioId: job.scenarioId, sourceAudioPath: job.sourceAudioPath },
          data: { audioStatus: 'PROCESSING', processingError: null },
        })).count,
      }));
    assert.equal(await prepare(second, produced, 'ci-producer-worker'), true);
    const convertedPath = await convertAndStoreMp3WithStorage(produced.sourceAudioPath, () => storage);
    safeWorkerPhase = 'producer converted audio verification';
    assert.match(convertedPath, /^ci\/producer\.[a-f0-9-]{36}\.mp3$/);
    verifyMp3(convertedPath);
    safeWorkerPhase = 'producer database publish';
    const beforePublish = await producerState(webm.scenarioId);
    safeWorkerPhase = 'producer pre-publish state';
    assert.equal(beforePublish.status, 'PROCESSING');
    assert.equal(beforePublish.audio_status, 'PROCESSING');
    assert.equal(beforePublish.processed_audio_path, null);
    safeWorkerPhase = 'producer publish completion';
    assert.equal(await second.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, produced, 'ci-producer-worker', convertedPath)), true);
    safeWorkerPhase = 'producer published state';
    const ready = await producerState(webm.scenarioId);
    safeWorkerPhase = 'producer queue terminal state';
    assert.equal(ready.status, 'COMPLETED');
    safeWorkerPhase = 'producer response terminal state';
    assert.equal(ready.audio_status, 'READY');
    safeWorkerPhase = 'producer path persistence';
    assert.equal(ready.processed_audio_path, convertedPath);
    safeWorkerPhase = 'producer attempt preservation';
    assert.equal(ready.attempts, 1);
    const mp3 = producerInput('ci-producer-mp3', 'ci/producer.mp3');
    safeWorkerPhase = 'direct MP3 persistence';
    await first.$transaction(tx => persistConfirmedRoleplayAudio(tx, mp3));
    const direct = await producerState(mp3.scenarioId);
    safeWorkerPhase = 'direct MP3 state';
    assert.equal(direct.audio_status, 'READY');
    assert.equal(direct.job_id, null);
    const aborted = producerInput('ci-producer-abort', 'ci/producer-abort.webm');
    safeWorkerPhase = 'producer transaction rollback';
    await assert.rejects(first.$transaction(async tx => {
      await persistConfirmedRoleplayAudio(tx, aborted);
      throw new Error('Synthetic later session update failure');
    }), /Synthetic later session update failure/);
    assert.equal(await producerState(aborted.scenarioId), undefined);
    assert.equal((await observer.query('SELECT count(*)::int AS n FROM public.roleplay_audio_jobs WHERE scenario_id=$1', [aborted.scenarioId])).rows[0]?.n, 0);
    // Job source uniqueness must roll back the response inserted immediately
    // before the failed job creation, even if the response scenario differs.
    const conflicting = producerInput('ci-producer-conflict', webm.sourceAudioPath);
    safeWorkerPhase = 'producer unique source conflict';
    await assert.rejects(first.$transaction(tx => persistConfirmedRoleplayAudio(tx, conflicting)));
    assert.equal(await producerState(conflicting.scenarioId), undefined);
    assert.equal(await claim(second, 'ci-producer-worker'), null);
    assert.deepEqual(await producerState(webm.scenarioId), ready);
    // A successful remote write with a lost acknowledgement must not publish
    // READY. A new lease uses a distinct immutable object and fences the old.
    await observer.query("INSERT INTO public.roleplay_scenarios VALUES ('ci-producer-lost-ack')");
    const lost = producerInput('ci-producer-lost-ack', 'ci/producer-lost-ack.webm');
    objects.set(lost.sourceAudioPath, generated.stdout);
    safeWorkerPhase = 'lost upload acknowledgement setup';
    await first.$transaction(tx => persistConfirmedRoleplayAudio(tx, lost));
    await observer.query(
      "UPDATE public.roleplay_audio_jobs SET available_at=now()-interval '1 minute' WHERE scenario_id=$1",
      [lost.scenarioId],
    );
    const oldAttempt = await claim(first, 'ci-conversion-old');
    safeWorkerPhase = 'lost upload acknowledgement claim';
    assert.ok(oldAttempt);
    assert.equal(oldAttempt.sourceAudioPath, lost.sourceAudioPath);
    safeWorkerPhase = 'lost upload acknowledgement prepare';
    assert.equal(await prepare(first, oldAttempt, 'ci-conversion-old'), true);
    loseUploadAck = true;
    safeWorkerPhase = 'lost upload acknowledgement conversion';
    await assert.rejects(convertAndStoreMp3WithStorage(oldAttempt.sourceAudioPath, () => storage),
      /Failed to upload MP3: StorageError/);
    const oldPaths = [...objects.keys()].filter(path => path.startsWith('ci/producer-lost-ack.') && path.endsWith('.mp3'));
    assert.equal(oldPaths.length, 1);
    verifyMp3(oldPaths[0]);
    const uncertain = await producerState(lost.scenarioId);
    safeWorkerPhase = 'lost upload acknowledgement state';
    assert.equal(uncertain.status, 'PROCESSING');
    assert.equal(uncertain.audio_status, 'PROCESSING');
    assert.equal(uncertain.processed_audio_path, null);
    assert.equal(await claim(second, 'ci-conversion-new'), null);
    await observer.query("UPDATE public.roleplay_audio_jobs SET locked_at=now()-interval '6 minutes' WHERE id=$1", [oldAttempt.id]);
    safeWorkerPhase = 'lost upload acknowledgement reclaim';
    const newAttempt = await claim(second, 'ci-conversion-new');
    assert.ok(newAttempt);
    assert.equal(newAttempt.id, oldAttempt.id);
    assert.equal(newAttempt.attempts, 2);
    safeWorkerPhase = 'lost upload acknowledgement retry prepare';
    assert.equal(await prepare(second, newAttempt, 'ci-conversion-new'), true);
    loseUploadAck = false;
    safeWorkerPhase = 'lost upload acknowledgement retry convert';
    const newPath = await convertAndStoreMp3WithStorage(newAttempt.sourceAudioPath, () => storage);
    assert.notEqual(newPath, oldPaths[0]);
    verifyMp3(newPath);
    safeWorkerPhase = 'lost upload acknowledgement old lease fence';
    assert.equal(await first.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, oldAttempt, 'ci-conversion-old', oldPaths[0])), false);
    assert.equal((await producerState(lost.scenarioId)).processed_audio_path, null);
    safeWorkerPhase = 'lost upload acknowledgement publish';
    assert.equal(await second.$transaction(tx =>
      completeRoleplayAudioJobIfLeaseOwned(tx, newAttempt, 'ci-conversion-new', newPath)), true);
    const final = await producerState(lost.scenarioId);
    safeWorkerPhase = 'lost upload acknowledgement final state';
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
    safeWorkerPhase = 'failure backoff and retry exhaustion';
    await observer.query("INSERT INTO public.roleplay_scenarios VALUES ('ci-failure-retry')");
    const retryInput = producerInput('ci-failure-retry', 'ci/failure-retry.webm');
    await first.$transaction(tx => persistConfirmedRoleplayAudio(tx, retryInput));
    await observer.query(
      "UPDATE public.roleplay_audio_jobs SET available_at=now()-interval '1 minute' WHERE scenario_id=$1",
      [retryInput.scenarioId],
    );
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

    safeWorkerPhase = 'exhausted lease sweep';
    // Exercise the real exhausted-lease sweep, including the earlier
    // exhausted job whose source response is absent.
    const sweep = (db: PrismaClient) => failExhaustedRoleplayAudioLeases(db, 5);
    const missingFailures = await sweep(first);
    assert.deepEqual(missingFailures.map(row => row.id), ['ci-missing-job']);
    assert.equal((await missingState()).status, 'FAILED');
    assert.deepEqual(await sweep(second), []);

    await observer.query(`
      INSERT INTO public.roleplay_scenarios
        SELECT 'ci-sweep-' || lpad(n::text, 2, '0') FROM generate_series(1, 53) n;
      INSERT INTO public.roleplay_responses (id, scenario_id, source_audio_path, audio_status)
        SELECT 'ci-sweep-response-' || lpad(n::text, 2, '0'),
          'ci-sweep-' || lpad(n::text, 2, '0'),
          CASE WHEN n = 53 THEN 'ci/sweep-replacement.webm' ELSE 'ci/sweep-' || lpad(n::text, 2, '0') || '.webm' END,
          'PROCESSING'::public."AudioStatus"
        FROM generate_series(1, 53) n;
      INSERT INTO public.roleplay_audio_jobs
        (id, session_id, scenario_id, source_audio_path, status, attempts, max_attempts, locked_at, locked_by, updated_at, last_error)
        SELECT 'ci-sweep-job-' || lpad(n::text, 2, '0'), 'ci-session',
          'ci-sweep-' || lpad(n::text, 2, '0'),
          'ci/sweep-' || lpad(n::text, 2, '0') || '.webm',
          'PROCESSING', 5, 5, now()-interval '6 minutes', 'ci-sweep-owner', now(), 'fixture-private-provider-detail'
        FROM generate_series(1, 53) n;
      INSERT INTO public.roleplay_scenarios VALUES ('ci-sweep-fresh'), ('ci-sweep-reclaimable');
      INSERT INTO public.roleplay_responses (id, scenario_id, source_audio_path)
        VALUES ('ci-sweep-response-fresh','ci-sweep-fresh','ci/sweep-fresh.webm'),
          ('ci-sweep-response-reclaimable','ci-sweep-reclaimable','ci/sweep-reclaimable.webm');
      INSERT INTO public.roleplay_audio_jobs
        (id, session_id, scenario_id, source_audio_path, status, attempts, max_attempts, locked_at, locked_by, updated_at)
        VALUES ('ci-sweep-job-fresh','ci-session','ci-sweep-fresh','ci/sweep-fresh.webm','PROCESSING',5,5,now(),'ci-fresh-owner',now()),
          ('ci-sweep-job-reclaimable','ci-session','ci-sweep-reclaimable','ci/sweep-reclaimable.webm','PROCESSING',4,5,now()-interval '6 minutes','ci-reclaim-owner',now());
    `);
    const sweepRows = async () => (await observer.query(`
      SELECT j.id, j.status::text, j.attempts, j.locked_by, j.locked_at,
        j.last_error, j.updated_at, r.audio_status::text, r.processing_error, r.source_audio_path
      FROM public.roleplay_audio_jobs j JOIN public.roleplay_responses r ON r.scenario_id=j.scenario_id
      WHERE j.id LIKE 'ci-sweep-job-%' ORDER BY j.id
    `)).rows;
    const beforeSweep = await sweepRows();
    await assert.rejects(first.$transaction(async tx => {
      const batch = await failExhaustedRoleplayAudioLeases(tx, 5);
      assert.equal(batch.length, ROLEPLAY_EXHAUSTED_SWEEP_BATCH);
      throw new Error('Synthetic sweep rollback');
    }, {timeout: 15000}), /Synthetic sweep rollback/);
    assert.deepEqual(await sweepRows(), beforeSweep);

    // Hold one eligible row in a third connection. Two concurrent sweep
    // transactions must claim disjoint batches without waiting for it.
    let firstBatch: Array<{id: string; failedAt: Date}> = [];
    let secondBatch: Array<{id: string; failedAt: Date}> = [];
    await observer.query('BEGIN');
    try {
      await observer.query("SELECT id FROM public.roleplay_audio_jobs WHERE id='ci-sweep-job-01' FOR UPDATE");
      await first.$transaction(async tx => {
        firstBatch = await failExhaustedRoleplayAudioLeases(tx, 5);
        assert.equal(firstBatch.length, ROLEPLAY_EXHAUSTED_SWEEP_BATCH);
        secondBatch = await sweep(second);
        assert.equal(secondBatch.length, 2);
        assert.equal(new Set([...firstBatch, ...secondBatch].map(row => row.id)).size, 52);
        assert.ok(![...firstBatch, ...secondBatch].some(row => row.id === 'ci-sweep-job-01'));
      }, {timeout: 15000});
      assert.equal((await sweepRows()).find(row => row.id === 'ci-sweep-job-01')?.status, 'PROCESSING');
    } finally { await observer.query('ROLLBACK'); }
    const thirdBatch = await sweep(first);
    assert.deepEqual(thirdBatch.map(row => row.id), ['ci-sweep-job-01']);
    const eventRows = [...firstBatch, ...secondBatch, ...thirdBatch];
    assert.equal(new Set(eventRows.map(row => row.id)).size, 53);
    const swept = await sweepRows();
    for (const event of eventRows) {
      const row = swept.find(row => row.id === event.id);
      assert.ok(row);
      assert.equal(row.status, 'FAILED');
      assert.equal(row.attempts, 5);
      assert.equal(row.locked_by, null);
      assert.equal(row.locked_at, null);
      assert.equal(row.last_error, 'Worker lease expired after maximum attempts');
      assert.equal(event.failedAt.getTime(), row.updated_at.getTime());
      assert.equal(row.audio_status, event.id === 'ci-sweep-job-53' ? 'PROCESSING' : 'FAILED');
      assert.equal(row.processing_error, event.id === 'ci-sweep-job-53' ? null : row.last_error);
    }
    for (const id of ['ci-sweep-job-fresh', 'ci-sweep-job-reclaimable']) {
      assert.deepEqual(swept.find(row => row.id === id), beforeSweep.find(row => row.id === id));
    }
    assert.deepEqual(await sweep(second), []);
    assert.deepEqual(await sweepRows(), swept);
    assert.deepEqual(await producerState(webm.scenarioId), ready);
    assert.deepEqual(await producerState(lost.scenarioId), final);
    console.log('Exhausted lease sweep verified: bounded batches, locked row skipped, disjoint concurrent transitions, rollback, source binding and stable failure events.');

    safeWorkerPhase = 'notification persistence';
    // Notification persistence uses the actual Prisma delegates and stable
    // event IDs against a minimal disposable schema matching these fields.
    await observer.query(`
      CREATE TABLE public.user_profiles (
        id uuid PRIMARY KEY, role text
      );
      CREATE TABLE public.notifications (
        id text PRIMARY KEY, user_id uuid, title text NOT NULL, message text NOT NULL,
        type text DEFAULT 'info', category text DEFAULT 'system',
        is_read boolean DEFAULT false, link text, created_at timestamptz DEFAULT now()
      );
      INSERT INTO public.user_profiles VALUES
        ('123e4567-e89b-42d3-a456-426614174000', 'admin'),
        ('48fb69c9-2ea0-497b-b599-bfd1845ea812', 'ADMIN'),
        ('123e4567-e89b-42d3-a456-426614174001', 'interpreter');
    `);
    const adminIds = ['123e4567-e89b-42d3-a456-426614174000', '48fb69c9-2ea0-497b-b599-bfd1845ea812'];
    const noticeRows = async () => (await observer.query(
      'SELECT id, user_id::text, title, message, category, type, link, is_read, created_at FROM public.notifications ORDER BY id'
    )).rows;
    const firstNotice = audioFailureEventRow(adminIds[0], eventRows[0]);
    // Force a real database rejection on the second createMany batch.
    // Only a generated 64-character hash is interpolated in fixture DDL.
    const rejectNotice = async (id: string) => {
      assert.match(id, /^[a-f0-9]{64}$/);
      await observer.query("ALTER TABLE public.notifications ADD CONSTRAINT ci_reject_notice CHECK (id <> '" + id + "')");
    };
    const allowNotices = () => observer.query('ALTER TABLE public.notifications DROP CONSTRAINT ci_reject_notice');
    const beforeNotices = await sweepRows();
    await rejectNotice(audioFailureEventRow(adminIds[0], eventRows[50]).id);
    assert.equal(await notifyAudioJobFailures(eventRows, first), false);
    const partialNotices = await noticeRows();
    assert.equal(partialNotices.length, 100);
    await observer.query('UPDATE public.notifications SET is_read=true WHERE id=$1', [firstNotice.id]);
    const readNotice = (await noticeRows()).find(row => row.id === firstNotice.id);
    assert.equal(readNotice?.is_read, true);
    await allowNotices();
    // Two independent clients replay the exact committed events concurrently.
    assert.deepEqual(await Promise.all([
      notifyAudioJobFailures(eventRows, first),
      notifyAudioJobFailures(eventRows, second),
    ]), [true, true]);
    const deliveredNotices = await noticeRows();
    assert.equal(deliveredNotices.length, 106);
    assert.deepEqual(deliveredNotices.find(row => row.id === firstNotice.id), readNotice);
    for (const event of eventRows) {
      for (const admin of adminIds) {
        const expected = audioFailureEventRow(admin, event);
        const row = deliveredNotices.find(n => n.id === expected.id);
        assert.ok(row);
        assert.equal(row.user_id, admin);
        assert.equal(row.title, expected.title);
        assert.equal(row.message, expected.message);
        assert.equal(row.link, '/admin/roleplay-audio-jobs');
        assert.equal(row.category, 'roleplay');
        assert.equal(row.type, 'error');
      }
    }
    assert.doesNotMatch(JSON.stringify(deliveredNotices), /fixture-private-provider-detail|ci-sweep-job-|ci\/sweep-/);
    // Old/future failed rows are outside the actual reconciliation window.
    await observer.query(`
      INSERT INTO public.roleplay_audio_jobs
        (id, session_id, scenario_id, source_audio_path, status, attempts, max_attempts, updated_at)
        VALUES ('ci-notice-old','ci-session','ci-sweep-fresh','ci/notice-old.webm','FAILED',5,5,now()-interval '25 hours'),
          ('ci-notice-future','ci-session','ci-sweep-fresh','ci/notice-future.webm','FAILED',5,5,now()+interval '1 hour');
    `);
    const nowMs = Date.now() + 1000;
    const missingEvent = missingFailures[0];
    const missingNotice = audioFailureEventRow(adminIds[0], missingEvent);
    await rejectNotice(missingNotice.id);
    const startingCursor = 'ci-';
    assert.equal(await reconcileAudioJobNotifications(startingCursor, nowMs, first), startingCursor);
    assert.deepEqual(await noticeRows(), deliveredNotices);
    await allowNotices();
    // Simulate restart: cursor is lost, but persisted IDs remain stable.
    let cursor: string | null = null;
    let pages = 0;
    do {
      cursor = await reconcileAudioJobNotifications(cursor, nowMs, second);
      assert.ok(++pages <= 3);
    } while (cursor !== null);
    assert.equal(pages, 2);
    const recentFailures = (await observer.query(
      "SELECT id, updated_at FROM public.roleplay_audio_jobs WHERE status='FAILED' AND updated_at >= $1 AND updated_at <= $2",
      [new Date(nowMs - 86400000), new Date(nowMs)],
    )).rows;
    assert.equal(recentFailures.length, 55);
    const recoveredNotices = await noticeRows();
    assert.equal(recoveredNotices.length, 110);
    for (const row of recentFailures) {
      for (const admin of adminIds) {
        assert.ok(recoveredNotices.some(n => n.id === audioFailureEventRow(admin, { id: row.id, failedAt: row.updated_at }).id));
      }
    }
    assert.deepEqual(recoveredNotices.find(row => row.id === firstNotice.id), readNotice);
    // A new terminal transition of the same job must be a distinct notice,
    // while the prior event and its read state remain intact.
    const laterFailure = { id: eventRows[0].id, failedAt: new Date(nowMs + 1000) };
    await observer.query('UPDATE public.roleplay_audio_jobs SET updated_at=$1 WHERE id=$2 AND status=\'FAILED\'', [laterFailure.failedAt, laterFailure.id]);
    assert.equal(await notifyAudioJobFailures([laterFailure], first), true);
    assert.equal(await notifyAudioJobFailures([laterFailure], second), true);
    const allNotices = await noticeRows();
    assert.equal(allNotices.length, 112);
    assert.deepEqual(allNotices.find(row => row.id === firstNotice.id), readNotice);
    assert.ok(allNotices.some(row => row.id === audioFailureEventRow(adminIds[0], laterFailure).id && row.is_read === false));
    assert.deepEqual((await sweepRows()).filter(row => row.id !== laterFailure.id), beforeNotices.filter(row => row.id !== laterFailure.id));
    console.log('Audio notification persistence verified: partial batch failure, concurrent replay, read state preserved, cursor recovery, recent window and distinct terminal event.');

    await exerciseCiAudioTerminalOutbox(name, observer, first, second);
    await exerciseCiOutboxRestoreIdentity(name, observer);

    console.log('Frontend audio producer and worker consumer verified on isolated PostgreSQL: commit visibility, WebM handoff, direct MP3, rollback and duplicate source fencing.');

    console.log(`Isolated audio worker leases verified: unique source, SKIP LOCKED, bounded heartbeat rollback, stale reclaim, fenced and repeated completion, missing response rollback, exhausted claim exclusion, and lease recovery (${process.platform}).`);
  } finally {
    await Promise.allSettled(clients.map(client => client.$disconnect()));
    await observer.end().catch(() => undefined);
    try { if (created) await admin.query('DROP DATABASE "' + name + '"'); }
    finally { await admin.end(); }
  }
}
void main().catch((error: unknown) => {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : 'synthetic-assertion';
  console.error(`Isolated audio worker lease verification failed (${safeWorkerPhase}, ${code}).`);
  if (process.env.CI_SAFE_SYNTHETIC_DIAGNOSTICS === 'true' &&
      (code === 'synthetic-assertion' || code === 'ERR_ASSERTION') && error instanceof Error) {
    console.error(`Synthetic assertion detail: ${error.message}`);
  }
  process.exitCode = 1;
});
