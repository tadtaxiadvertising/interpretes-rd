import type { Client } from 'pg';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { executeReviewedMigrationTransaction, MigrationCommitUncertainError } from './reviewed-migration-source';

const active = ['DRAFT', 'INVITED', 'STARTED', 'IN_PROGRESS', 'SUBMITTED', 'UNDER_REVIEW'] as const;
const terminal = ['EVALUATED', 'PASSED', 'FAILED', 'EXPIRED', 'CANCELLED'] as const;

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
async function sqlState(action: () => Promise<unknown>): Promise<string | undefined> {
  try { await action(); }
  catch (error) { return (error as { code?: string })?.code; }
}

/** Test the exact historical migration, only inside the random CI database
 * owned and destroyed by verify-roleplay-upload-reservations-migration.ts.
 * Never pass a production/shared database or an existing application table. */
export async function verifyRoleplayCandidateUniqueness(first: Client, second: Client) {
  const identity = async (db: Client) => (await db.query<{ name: string; clean: boolean }>(
    "SELECT current_database() AS name, to_regclass('public.roleplay_sessions') IS NULL AND to_regtype('public.\"RoleplayStatus\"') IS NULL AS clean"
  )).rows[0];
  const a = await identity(first), b = await identity(second);
  check(process.env.CI === 'true' && process.env.NODE_ENV !== 'production' &&
    /^rp_upload_ci_[0-9a-f]{12}$/.test(a?.name ?? '') &&
    a.name === b?.name && a.clean && b.clean,
    'Fresh local disposable Roleplay database required');
  const path = 'prisma/migrations/20261026_roleplay_candidate_active_session_unique/migration.sql';
  const migration = await readFile(resolve(process.cwd(), path), 'utf8');
  const insert = (db: Client, id: string, candidate: number | null, status: string) =>
    db.query('INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,status) VALUES ($1,$2,$3)', [id,candidate,status]);

  // Minimal synthetic schema, separate from the subsequent atomic rehearsal.
  await first.query(`
    CREATE TYPE public."RoleplayStatus" AS ENUM ('DRAFT','INVITED','STARTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW','EVALUATED','PASSED','FAILED','EXPIRED','CANCELLED');
    CREATE TABLE public.roleplay_sessions(id text PRIMARY KEY, recruitment_candidate_id integer, status public."RoleplayStatus" NOT NULL);
  `);
  try {
    await insert(first, 'duplicate-a', 1, 'DRAFT');
    await insert(first, 'duplicate-b', 1, 'STARTED');
    let rejected: string | undefined;
    try { rejected = await sqlState(() => first.query(migration)); }
    finally { await first.query('ROLLBACK'); }
    check(rejected === 'P0001', 'Migration must reject pre-existing duplicate active candidates');
    const unchanged = await first.query<{ count: number; absent: boolean }>(
      "SELECT count(*)::int AS count, to_regclass('public.roleplay_candidate_active_session_key') IS NULL AS absent FROM public.roleplay_sessions"
    );
    check(unchanged.rows[0]?.count === 2 && unchanged.rows[0]?.absent,
      'Rejected migration changed synthetic records or created an index');
    // Remove only the synthetic conflict inside this throwaway database.
    await first.query("DELETE FROM public.roleplay_sessions WHERE id='duplicate-b'");
    // Exercise the same transaction function as the production CLI, but
    // using only the exact reviewed source and two disposable connections.
    await first.query("SET statement_timeout='10s'");
    await second.query("SET statement_timeout='10s'");
    const indexPresent = async (client: Client) => (await client.query<{ present: boolean }>(
      "SELECT to_regclass('public.roleplay_candidate_active_session_key') IS NOT NULL AS present"
    )).rows[0]?.present;
    const canAcquire = async () => {
      await second.query('BEGIN');
      try {
        const result = await second.query<{ acquired: boolean }>(
          'SELECT pg_try_advisory_xact_lock(194, 20261105) AS acquired'
        );
        return result.rows[0]?.acquired;
      } finally { await second.query('ROLLBACK'); }
    };
    const originalRows = (await first.query('SELECT * FROM public.roleplay_sessions ORDER BY id')).rows;
    for (const mode of ['before-commit', 'rollback-tag', 'lost-ack', 'success'] as const) {
      let observedBoundary = false;
      let observedRollbackTag = false;
      const port = {
        async query(sql: string) {
          if (sql === 'COMMIT') {
            // Observe the real database immediately before the runner commits.
            check(await indexPresent(first) === true, 'DDL not visible to its own transaction');
            check(await indexPresent(second) === false, 'DDL committed before runner boundary');
            check(await canAcquire() === false, 'Migration transaction lock released prematurely');
            observedBoundary = true;
            if (mode === 'before-commit') return first.query('SELECT 1/0');
            if (mode === 'rollback-tag') {
              // Deliberately abort only the disposable transaction and then
              // let PostgreSQL respond to COMMIT with its real command tag.
              check(await sqlState(() => first.query('SELECT 1/0')) === '22012',
                'Synthetic transaction abort failed');
              const response = await first.query('COMMIT');
              observedRollbackTag = response.command === 'ROLLBACK';
              return response;
            }
            if (mode === 'lost-ack') {
              await first.query('COMMIT');
              // Simulate acknowledgement loss after real durable COMMIT.
              throw new Error('synthetic lost acknowledgement');
            }
          }
          return first.query(sql);
        },
      };
      let outcome: unknown;
      try { await executeReviewedMigrationTransaction(port, path, migration); }
      catch (error) { outcome = error; }
      check(observedBoundary, 'Runner never reached verified commit boundary');
      if (mode === 'success') {
        check(outcome === undefined, 'Acknowledged COMMIT must succeed');
      } else {
        check(outcome instanceof MigrationCommitUncertainError, 'Uncertain COMMIT must require reconciliation');
        if (mode === 'before-commit') {
          check((outcome.originalError as { code?: string })?.code === '22012', 'Unexpected injected SQL failure');
        } else if (mode === 'rollback-tag') {
          check(observedRollbackTag, 'PostgreSQL did not return the expected ROLLBACK tag');
          check(outcome.originalError instanceof Error &&
            outcome.originalError.message === 'Expected PostgreSQL COMMIT command tag',
            'ROLLBACK command tag was not rejected by the runner');
        } else {
          check(outcome.originalError instanceof Error &&
            outcome.originalError.message === 'synthetic lost acknowledgement', 'Unexpected acknowledgement failure');
        }
      }
      check(await indexPresent(second) === (mode === 'lost-ack' || mode === 'success'),
        'Unexpected independently observed index state');
      check(await canAcquire() === true, 'Migration transaction lock not released after completion');
      const rows = (await second.query('SELECT * FROM public.roleplay_sessions ORDER BY id')).rows;
      check(JSON.stringify(rows) === JSON.stringify(originalRows), 'Migration changed original fixture rows');
      // Only reset our disposable fixture so the acknowledged success path
      // starts without an index. Never do this as production reconciliation.
      if (mode === 'lost-ack') await first.query('DROP INDEX public.roleplay_candidate_active_session_key');
    }
    // Preserve the existing standalone historical-source test too.
    await first.query('DROP INDEX public.roleplay_candidate_active_session_key');
    await first.query(migration);
    console.log('Reviewed migration runner verified: shared transaction code, lock held before commit, late SQL error rollback, rejected real ROLLBACK command tag, simulated lost acknowledgement after durable COMMIT, and committed DDL visibility.');

    // Every included status conflicts with a new active session; terminal
    // history and unassigned sessions must remain compatible.
    for (const [i, status] of active.entries()) {
      const candidate = i + 10;
      await insert(first, 'active-' + i, candidate, status);
      check(await sqlState(() => insert(first, 'conflict-' + i, candidate, 'STARTED')) === '23505',
        'Active status escaped the unique index: ' + status);
    }
    for (const [i, status] of terminal.entries()) {
      await insert(first, 'history-' + i, 1, status);
    }
    await insert(first, 'null-a', null, 'DRAFT');
    await insert(first, 'null-b', null, 'STARTED');
    check(await sqlState(() => first.query(
      "UPDATE public.roleplay_sessions SET status='STARTED' WHERE id='history-0'"
    )) === '23505', 'Terminal-to-active update bypassed uniqueness');

    // Two independent sessions competing for the same candidate. Autocommit
    // ensures that one winner is durable before the loser sees SQLSTATE 23505.
    await first.query("SET statement_timeout='10s'");
    await second.query("SET statement_timeout='10s'");
    const race = await Promise.allSettled([
      insert(first, 'race-a', 100, 'DRAFT'),
      insert(second, 'race-b', 100, 'STARTED'),
    ]);
    check(race.filter(r => r.status === 'fulfilled').length === 1 &&
      race.every(r => r.status === 'fulfilled' || r.reason?.code === '23505'),
      'Concurrent candidate creation did not produce exactly one winner');
    const winner = await first.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM public.roleplay_sessions WHERE recruitment_candidate_id=100'
    );
    check(winner.rows[0]?.count === 1, 'Concurrent candidate creation persisted duplicates');
    await first.query("UPDATE public.roleplay_sessions SET status='FAILED' WHERE recruitment_candidate_id=100");
    await insert(second, 'race-retry', 100, 'STARTED');
    const retry = await first.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM public.roleplay_sessions WHERE recruitment_candidate_id=100'
    );
    check(retry.rows[0]?.count === 2, 'Terminal history was not retained on legitimate retry');
    console.log('Candidate active-session uniqueness verified: duplicate preflight rollback, six active states, terminal history, null owners, update conflict and concurrent creation.');
  } finally {
    await first.query('ROLLBACK');
    await first.query('RESET statement_timeout');
    await second.query('RESET statement_timeout');
    // Only the synthetic table and type created above; the outer verifier
    // also destroys its randomly named database on success or failure.
    await first.query('DROP TABLE public.roleplay_sessions; DROP TYPE public."RoleplayStatus"');
  }
}
