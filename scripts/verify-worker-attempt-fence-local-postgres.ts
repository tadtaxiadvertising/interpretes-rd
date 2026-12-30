import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { executeReviewedMigrationTransaction } from './reviewed-migration-source';
import { claimRoleplayAudioJob, completeRoleplayAudioJobIfLeaseOwned, renewRoleplayAudioHeartbeat } from '../src/lib/roleplay-audio-worker-lease';

function readLocalDisposableTarget(raw: string | undefined) {
  if (!raw) throw new Error('Explicit local disposable PostgreSQL URL required');
  const url = new URL(raw);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      url.username !== 'postgres' || url.port !== '55439' ||
      url.pathname !== '/interpreters_e2e' || url.hash || !url.password ||
      url.searchParams.get('schema') !== 'public' || url.searchParams.get('sslmode') !== 'disable' ||
      [...url.searchParams.keys()].some(key => !['schema', 'sslmode'].includes(key))) {
    throw new Error('Local disposable PostgreSQL target rejected');
  }
  return {
    host: '127.0.0.1', port: 55439, user: 'postgres', password: decodeURIComponent(url.password),
    database: 'interpreters_e2e', ssl: false as const, connectionTimeoutMillis: 5000,
    statement_timeout: 10000, query_timeout: 15000,
  };
}

async function main() {
  const adminConfig = readLocalDisposableTarget(process.env.WORKER_LEASE_DISPOSABLE_DATABASE_URL);
  const database = 'rp_attempt_ci_' + randomBytes(6).toString('hex');
  const config = { ...adminConfig, database };
  const admin = new Client(adminConfig);
  const observer = new Client(config);
  const clients: PrismaClient[] = [];
  let created = false;
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    await admin.query(`ALTER DATABASE "${database}" SET timezone TO 'UTC'`);
    created = true;
    await observer.connect();
    const identity = await observer.query<{ database: string; version: string; port: number }>(
      'SELECT current_database() AS database, current_setting($1) AS version, inet_server_port() AS port',
      ['server_version'],
    );
    assert.equal(identity.rows[0]?.database, database);
    assert.equal(identity.rows[0]?.port, 55439);
    assert.match(identity.rows[0]?.version ?? '', /^17\./);

    await observer.query(`
      CREATE TABLE public.roleplay_sessions (id text PRIMARY KEY);
      CREATE TABLE public.roleplay_scenarios (
        id text PRIMARY KEY,
        session_id text NOT NULL DEFAULT 'fixture-session'
          REFERENCES public.roleplay_sessions(id) ON DELETE CASCADE
      );
      CREATE TYPE public."AudioStatus" AS ENUM ('UPLOADED','PROCESSING','READY','FAILED');
      CREATE TABLE public.roleplay_responses (
        id text PRIMARY KEY,
        scenario_id text UNIQUE NOT NULL REFERENCES public.roleplay_scenarios(id) ON DELETE CASCADE,
        source_audio_path text,
        processed_audio_path text,
        audio_status public."AudioStatus" NOT NULL DEFAULT 'UPLOADED',
        processing_error text
      );
      INSERT INTO public.roleplay_sessions VALUES ('fixture-session');
    `);
    const migrationPath = 'prisma/migrations/20261108143000_roleplay_audio_job_queue/migration.sql';
    await executeReviewedMigrationTransaction(observer, migrationPath, await readFile(migrationPath, 'utf8'));
    clients.push(new PrismaClient({ adapter: new PrismaPg({ ...config, max: 2 }) }));
    clients.push(new PrismaClient({ adapter: new PrismaPg({ ...config, max: 2 }) }));
    const [first, second] = clients;
    const enqueue = async (id: string, sessionId: string, scenarioId: string, source: string) => {
      await observer.query('INSERT INTO public.roleplay_scenarios(id,session_id) VALUES($1,$2)', [scenarioId, sessionId]);
      await observer.query('INSERT INTO public.roleplay_responses(id,scenario_id,source_audio_path) VALUES($1,$2,$3)', [`response-${id}`, scenarioId, source]);
      await observer.query(
        'INSERT INTO public.roleplay_audio_jobs(id,session_id,scenario_id,source_audio_path,available_at,updated_at) VALUES($1,$2,$3,$4,now()-interval \'1 minute\',now())',
        [id, sessionId, scenarioId, source],
      );
    };
    const claim = (db: PrismaClient, worker: string) => claimRoleplayAudioJob(db, worker, 5);
    const state = async (id: string) => (await observer.query(`
      SELECT j.status::text,j.attempts,j.locked_by,j.locked_at,r.audio_status::text,r.processed_audio_path
      FROM public.roleplay_audio_jobs j LEFT JOIN public.roleplay_responses r ON r.scenario_id=j.scenario_id
      WHERE j.id=$1
    `, [id])).rows[0];

    await enqueue('heartbeat-job', 'fixture-session', 'heartbeat-scenario', 'ci/heartbeat.webm');
    const heartbeatOld = await claim(first, 'same-worker-heartbeat');
    assert.ok(heartbeatOld);
    await observer.query("UPDATE public.roleplay_audio_jobs SET locked_at=now()-interval '6 minutes' WHERE id='heartbeat-job'");
    const heartbeatNew = await claim(second, 'same-worker-heartbeat');
    assert.ok(heartbeatNew);
    assert.equal(heartbeatNew.attempts, heartbeatOld.attempts + 1);
    const beforeHeartbeat = await state('heartbeat-job');
    assert.equal(await renewRoleplayAudioHeartbeat(first, heartbeatOld, 'same-worker-heartbeat'), false,
      'delayed heartbeat from old attempt must be fenced even when worker owner matches');
    assert.deepEqual(await state('heartbeat-job'), beforeHeartbeat);

    await enqueue('completion-job', 'fixture-session', 'completion-scenario', 'ci/completion.webm');
    const completionOld = await claim(first, 'same-worker-completion');
    assert.ok(completionOld);
    assert.equal(completionOld.id, 'completion-job');
    await observer.query("UPDATE public.roleplay_audio_jobs SET locked_at=now()-interval '6 minutes' WHERE id='completion-job'");
    const completionNew = await claim(second, 'same-worker-completion');
    assert.ok(completionNew);
    assert.equal(completionNew.attempts, completionOld.attempts + 1);
    const beforeCompletion = await state('completion-job');
    assert.equal(await second.$transaction(tx => completeRoleplayAudioJobIfLeaseOwned(
      tx, completionOld, 'same-worker-completion', 'ci/completion.stale.mp3')),
    false, 'delayed completion from old attempt must be fenced even when worker owner matches');
    assert.deepEqual(await state('completion-job'), beforeCompletion);
    assert.equal(await second.$transaction(tx => completeRoleplayAudioJobIfLeaseOwned(
      tx, completionNew, 'same-worker-completion', 'ci/completion.current.mp3')), true);
    assert.deepEqual(await state('completion-job'), {
      status: 'COMPLETED', attempts: completionNew.attempts, locked_by: null, locked_at: null,
      audio_status: 'READY', processed_audio_path: 'ci/completion.current.mp3',
    });

    const waitForLockedWriter = async () => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const waiting = await observer.query<{ waiting: boolean }>(`
          SELECT EXISTS(SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock') AS waiting
        `);
        if (waiting.rows[0]?.waiting) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error('Concurrent delete fixture did not establish a PostgreSQL lock wait');
    };

    for (const removal of [
      { kind: 'session', sessionId: 'delete-session', scenarioId: 'delete-session-scenario', jobId: 'delete-session-job' },
      { kind: 'scenario', sessionId: 'fixture-session', scenarioId: 'delete-scenario', jobId: 'delete-scenario-job' },
    ] as const) {
      if (removal.kind === 'session') await observer.query('INSERT INTO public.roleplay_sessions VALUES($1)', [removal.sessionId]);
      await enqueue(removal.jobId, removal.sessionId, removal.scenarioId, `ci/${removal.kind}.webm`);
      const active = await claim(first, `delete-worker-${removal.kind}`);
      assert.ok(active);
      assert.equal(active.id, removal.jobId);
      await observer.query('BEGIN');
      try {
        await observer.query(removal.kind === 'session'
          ? 'DELETE FROM public.roleplay_sessions WHERE id=$1'
          : 'DELETE FROM public.roleplay_scenarios WHERE id=$1',
        [removal.kind === 'session' ? removal.sessionId : removal.scenarioId]);
        const delayedCompletion = first.$transaction(tx => completeRoleplayAudioJobIfLeaseOwned(
          tx, active, `delete-worker-${removal.kind}`, `ci/${removal.kind}.late.mp3`));
        await waitForLockedWriter();
        await observer.query('COMMIT');
        assert.equal(await delayedCompletion, false);
      } catch (error) {
        await observer.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
      const afterDelete = await observer.query<{ scenarios: number; responses: number; jobs: number }>(`
        SELECT
          (SELECT count(*)::int FROM public.roleplay_scenarios WHERE id=$1) AS scenarios,
          (SELECT count(*)::int FROM public.roleplay_responses WHERE scenario_id=$1) AS responses,
          (SELECT count(*)::int FROM public.roleplay_audio_jobs WHERE id=$2) AS jobs
      `, [removal.scenarioId, removal.jobId]);
      assert.deepEqual(afterDelete.rows[0], { scenarios: 0, responses: 0, jobs: 0 });
    }

    console.log('New PostgreSQL 17.12 worker cases passed: same-owner stale heartbeat and completion fenced by attempt, and concurrent session/scenario deletion safely prevents late publication.');
  } finally {
    await Promise.allSettled(clients.map(client => client.$disconnect()));
    await observer.end().catch(() => undefined);
    try { if (created) await admin.query(`DROP DATABASE "${database}"`); }
    finally { await admin.end(); }
  }
}

void main().catch((error: unknown) => {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : 'synthetic-assertion';
  console.error(`Local disposable worker attempt-fence verification failed (${code}).`);
  if (process.env.SAFE_LOCAL_WORKER_DIAGNOSTICS === 'true' && error instanceof Error) {
    console.error(`Synthetic assertion detail: ${error.message}`);
  }
  process.exitCode = 1;
});
