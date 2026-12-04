/**
 * CI-only concurrency check of the exact tagged SQL used by legacy retries.
 * The local disposable service has the Prisma schema applied by CI.
 * No environment connection strings, secrets, or production endpoints.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import { ROLEPLAY_PASS_THRESHOLD } from '../../src/lib/roleplay/scoring';

if (process.env.CI !== 'true' || process.env.GITHUB_ACTIONS !== 'true') {
  throw new Error('Roleplay retry SQL verifier is CI-only');
}

function exactQuery(path: string, pattern: RegExp, names: string[]): string {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const matches = [...source.matchAll(pattern)];
  assert.equal(matches.length, 1, 'Expected exactly one production query');
  const placeholders: string[] = [];
  const query = matches[0][1].replace(/\$\{([^}]+)\}/g, (_match, name: string) => {
    placeholders.push(name);
    return '$' + placeholders.length;
  });
  assert.deepEqual(placeholders, names, 'Production query parameter contract changed');
  return query;
}

const sessionSql = exactQuery('../../src/lib/roleplay/legacy-retry-boundary.ts',
  /\$queryRaw<RetryRow\[\]>\x60([\s\S]*?)\x60/g, ['sessionId', 'candidateId']);
const qaSql = exactQuery('../../src/app/actions/roleplay.ts',
  /const failedQa = await tx\.\$queryRaw<\{ failed: number \}\[\]>\x60([\s\S]*?)\x60/g,
  ['previousSession.id', 'candidate.id', 'ROLEPLAY_PASS_THRESHOLD']);

function localClient(name: string) {
  return new Client({
    host: '127.0.0.1', port: 5432, database: 'interpreters_e2e',
    user: 'postgres', password: 'postgres', ssl: false,
    connectionTimeoutMillis: 5_000, query_timeout: 15_000,
    application_name: name,
  });
}
const a = localClient('retry-ci-reader');
const b = localClient('retry-ci-writer');
const sessionId = 'ci-roleplay-retry-lock-fixture';
let candidateId: number | undefined;
let qaId: number | undefined;
let seeded = false;

async function begin(c: Client) {
  await c.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  await c.query("SET LOCAL statement_timeout = '10s'");
}
async function lockSession(owner: number) {
  return a.query(sessionSql, [sessionId, owner]);
}
async function readQa(owner: number) {
  return a.query(qaSql, [sessionId, owner, ROLEPLAY_PASS_THRESHOLD]);
}
async function main() {
  await a.connect();
  try {
    await b.connect();
    const identity = await a.query("SELECT current_database() AS db, inet_server_port() AS port, to_regclass('public.roleplay_project_assignments') IS NULL AS legacy");
    assert.deepEqual(identity.rows[0], { db: 'interpreters_e2e', port: 5432, legacy: true });
    const empty = await a.query('SELECT NOT EXISTS (SELECT 1 FROM public.roleplay_sessions) AND NOT EXISTS (SELECT 1 FROM public.qa_scores) AS empty');
    assert.equal(empty.rows[0].empty, true, 'Expected disposable empty roleplay/QA tables');

    // The second connection must see the fixture. Commit only synthetic rows,
    // then delete those exact rows in finally; the CI service is disposable.
    await begin(a);
    candidateId = (await a.query<{ id: number }>(
      "INSERT INTO public.recruitment_candidates (name,email) VALUES ('Synthetic CI','retry-lock@example.invalid') RETURNING id"
    )).rows[0].id;
    qaId = (await a.query<{ id: number }>(
      'INSERT INTO public.qa_scores (audit_date,total_score,critical_error) VALUES (now(),60,false) RETURNING id'
    )).rows[0].id;
    await a.query(`INSERT INTO public.roleplay_sessions
      (id,recruitment_candidate_id,qa_score_id,base_audio_url,status,updated_at)
      VALUES ($1,$2,$3,'synthetic-ci','EVALUATED',now())`, [sessionId, candidateId, qaId]);
    await a.query('COMMIT');
    seeded = true;

    // Exact production session query must reject the wrong owner and return
    // compatible legacy metadata before the QA row can authorize a retry.
    await begin(a);
    assert.equal((await lockSession(candidateId + 1)).rowCount, 0);
    const locked = await lockSession(candidateId);
    assert.equal(locked.rowCount, 1);
    assert.equal(locked.rows[0].status, 'EVALUATED');
    assert.equal(locked.rows[0].registryPresent, false);
    assert.equal(locked.rows[0].sequentialColumn, false);
    assert.equal((await readQa(candidateId)).rowCount, 1);

    // A held QA lock must prevent a concurrent score update. Require the
    // PostgreSQL lock_timeout SQLSTATE, not a generic exception or timing guess.
    await begin(b);
    await b.query("SET LOCAL lock_timeout = '250ms'");
    await assert.rejects(
      b.query('UPDATE public.qa_scores SET total_score=90 WHERE id=$1', [qaId]),
      (error: unknown) => (error as { code?: string }).code === '55P03',
    );
    await b.query('ROLLBACK');
    await a.query('ROLLBACK');

    // Reverse order: a writer corrects the score before the QA lock is acquired.
    // Observe actual blocking via pg_blocking_pids, then release the writer.
    await begin(b);
    await b.query('UPDATE public.qa_scores SET total_score=90 WHERE id=$1', [qaId]);
    await begin(a);
    assert.equal((await lockSession(candidateId)).rowCount, 1);
    const readerPid = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const writerPid = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const pending = readQa(candidateId).then(
      result => ({ result, error: null }), error => ({ result: null, error }),
    );
    let blocked = false;
    for (let i = 0; i < 100; i++) {
      const observed = await b.query('SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked', [writerPid, readerPid]);
      if (observed.rows[0].blocked) { blocked = true; break; }
      await delay(25);
    }
    // Always release the writer before awaiting the reader.
    await b.query('COMMIT');
    const outcome = await pending;
    assert.equal(blocked, true, 'Expected QA reader to wait for concurrent writer');
    if (outcome.error) throw outcome.error;
    assert.equal(outcome.result?.rowCount, 0, 'Corrected passing QA must not authorize a retry');
    await a.query('ROLLBACK');

    // Missing linked QA is also ineligible. A genuine critical error remains
    // eligible even with a high total, preserving the existing policy.
    await begin(a);
    await a.query('UPDATE public.qa_scores SET critical_error=true WHERE id=$1', [qaId]);
    assert.equal((await lockSession(candidateId)).rowCount, 1);
    assert.equal((await readQa(candidateId)).rowCount, 1);
    await a.query('UPDATE public.roleplay_sessions SET qa_score_id=NULL WHERE id=$1', [sessionId]);
    assert.equal((await readQa(candidateId)).rowCount, 0);
    await a.query('ROLLBACK');
    console.log('Isolated roleplay retry SQL and concurrent QA locking verified.');
  } finally {
    await b.query('ROLLBACK').catch(() => undefined);
    await a.query('ROLLBACK').catch(() => undefined);
    try {
      if (seeded) {
        await begin(a);
        await a.query('DELETE FROM public.roleplay_sessions WHERE id=$1 AND recruitment_candidate_id=$2', [sessionId, candidateId]);
        await a.query('DELETE FROM public.qa_scores WHERE id=$1', [qaId]);
        await a.query('DELETE FROM public.recruitment_candidates WHERE id=$1', [candidateId]);
        await a.query('COMMIT');
      }
    } finally {
      await a.end().catch(() => undefined);
      await b.end().catch(() => undefined);
    }
  }
}
void main().catch(() => {
  console.error('Isolated roleplay retry SQL verification failed');
  process.exitCode = 1;
});
