import type { Client } from 'pg';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startCiCommitResponseProxy } from './ci-migration-commit-response-proxy';
import { executeReviewedMigrationTransaction, MigrationCommitUncertainError, reviewedMigrationSources } from './reviewed-migration-source';
import { readCandidateIndexEvidence, classifyCandidateIndexEvidence } from './roleplay-candidate-index-evidence';
import { candidateMigrationName, readCandidateMigrationHistory, combineCandidateMigrationEvidence } from './roleplay-candidate-migration-history';
import { inspectCiCandidateRecoverySnapshot, type RecoverySnapshot } from './ci-candidate-recovery-snapshot';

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
export async function verifyRoleplayCandidateUniqueness(
  first: Client,
  second: Client,
  makeDisconnectWriter: () => Client,
  makeLostAckWriter: (port: number) => Client,
  onPhase: (phase: string) => void = () => undefined,
) {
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
    // Establish a separately authored reference on the same disposable server
    // and table; never use the target index as its own expected predicate.
    const expectedWhere = "recruitment_candidate_id IS NOT NULL AND status IN ('DRAFT','INVITED','STARTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW')";
    await first.query('CREATE UNIQUE INDEX ci_expected_candidate_index ON public.roleplay_sessions (recruitment_candidate_id) WHERE ' + expectedWhere);
    const reference = await readCandidateIndexEvidence(first, 'ci_expected_candidate_index');
    check(reference?.shape_matches === true && typeof reference.predicate === 'string' && reference.predicate.length > 0,
      'Independent candidate index reference not established');
    const expectedPredicate = reference.predicate;
    await first.query('DROP INDEX public.ci_expected_candidate_index');
    const verdict = async (client: Client) => classifyCandidateIndexEvidence(
      await readCandidateIndexEvidence(client), expectedPredicate,
    );
    check(await verdict(second) === 'absent', 'Expected absent index before runner rehearsal');
    // Terminate only a newly created, explicitly identified CI backend.
    // The existing observer and fixture writer must remain usable.
    onPhase('before-commit backend termination');
    const disconnectWriter = makeDisconnectWriter();
    // pg may emit an asynchronous error as well as rejecting the query.
    // Attach before connect; the actual runner outcome is asserted below.
    disconnectWriter.on('error', () => undefined);
    let disconnectObserved = false;
    let commitQueryAttempted = false;
    let disconnectOutcome: unknown;
    try {
      await disconnectWriter.connect();
      await disconnectWriter.query("SET statement_timeout='10s'");
      const target = (await disconnectWriter.query<{
        pid: number; db: string; app: string; started: string;
      }>(`
        SELECT pid, datname AS db, application_name AS app, backend_start::text AS started
        FROM pg_catalog.pg_stat_activity WHERE pid = pg_backend_pid()
      `)).rows[0];
      const observer = (await second.query<{ pid: number; db: string }>(
        'SELECT pg_backend_pid() AS pid, current_database() AS db',
      )).rows[0];
      check(target && observer && target.db === a.name && observer.db === a.name &&
        /^rp_upload_ci_[0-9a-f]{12}$/.test(target.db) &&
        /^ci_migration_disconnect_[0-9a-f-]{36}$/.test(target.app) &&
        Number.isSafeInteger(target.pid) && target.pid > 0 && target.pid !== observer.pid &&
        typeof target.started === 'string' && target.started.length > 0,
        'Disposable disconnect backend identity not verified');
      const port = {
        async query(sql: string) {
          if (sql === 'COMMIT') {
            check(await indexPresent(disconnectWriter) === true, 'Disconnect fixture DDL missing inside writer');
            check(await verdict(second) === 'absent' && await canAcquire() === false,
              'Disconnect fixture committed or released its lock prematurely');
            // PostgreSQL 16 CI only: wait for the exact target backend to exit.
            // No broad session termination or caller-provided PID is allowed.
            const terminated = await second.query<{ terminated: boolean }>(`
              SELECT pg_catalog.pg_terminate_backend(pid, 5000) AS terminated
              FROM pg_catalog.pg_stat_activity
              WHERE pid = $1 AND datname = current_database()
                AND datname = $2 AND application_name = $3
                AND backend_start::text = $4 AND pid <> pg_backend_pid()
                AND backend_type = 'client backend'
            `, [target.pid, target.db, target.app, target.started]);
            check(terminated.rows.length === 1 && terminated.rows[0]?.terminated === true,
              'Exact disposable writer termination not confirmed');
            disconnectObserved = true;
            commitQueryAttempted = true;
          }
          // This is the real pg Client, not a synthetic rejected COMMIT promise.
          return disconnectWriter.query(sql);
        },
      };
      try { await executeReviewedMigrationTransaction(port, path, migration); }
      catch (error) { disconnectOutcome = error; }
      check(disconnectObserved && commitQueryAttempted &&
        disconnectOutcome instanceof MigrationCommitUncertainError,
        'Real disconnected client did not produce uncertain COMMIT outcome');
      check(await verdict(second) === 'absent', 'Disconnected transaction retained DDL');
      check(await canAcquire() === true, 'Disconnected transaction retained migration lock');
      const rows = (await second.query('SELECT * FROM public.roleplay_sessions ORDER BY id')).rows;
      check(JSON.stringify(rows) === JSON.stringify(originalRows), 'Disconnected transaction changed fixture rows');
      check((await first.query('SELECT 1 AS alive')).rows[0]?.alive === 1,
        'Unrelated fixture connection was interrupted');
    } finally {
      await disconnectWriter.end().catch(() => undefined);
    }
    console.log('Reviewed migration runner verified: actual isolated backend termination before COMMIT, uncertain outcome, rollback, lock release and fixture conservation.');

    // Real loss of server response AFTER submission: forward COMMIT to the
    // local disposable server, suppress its response, independently observe
    // durable DDL, then sever the socket. No artificial query rejection.
    onPhase('lost-commit-acknowledgement proxy');
    const proxy = await startCiCommitResponseProxy(
      a.name,
      Number(process.env.CI_DISPOSABLE_PG_PORT ?? '5432'),
    );
    let lostAckWriter: Client | undefined;
    let durableObserved = false;
    let actualRejection = false;
    let commitAttempts = 0;
    let withheld = 0;
    let lostAckOutcome: unknown;
    try {
      const writer = makeLostAckWriter(proxy.port);
      lostAckWriter = writer;
      writer.on('error', () => undefined);
      await writer.connect();
      const db = (await writer.query<{ db: string; app: string }>(
        'SELECT current_database() AS db, current_setting(\'application_name\') AS app',
      )).rows[0];
      check(db?.db === a.name && /^ci_migration_lost_ack_[0-9a-f-]{36}$/.test(db.app),
        'Proxied disposable writer identity not verified');
      await writer.query("SET statement_timeout='10s'");
      const port = {
        async query(sql: string) {
          if (sql !== 'COMMIT') return writer.query(sql);
          commitAttempts++;
          check(await indexPresent(writer) === true &&
            await verdict(second) === 'absent' && await canAcquire() === false,
            'Lost-response fixture did not reach uncommitted boundary');
          proxy.arm();
          // Observe the real driver's promise immediately, including any
          // asynchronous socket error, while the independent observer polls.
          const pending = writer.query(sql).then(
            result => ({ ok: true as const, result }),
            error => ({ ok: false as const, error: error as unknown }),
          );
          try {
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
              if (await verdict(second) === 'shape-match' &&
                  await canAcquire() === true && proxy.withheldBytes() > 0) {
                durableObserved = true;
                withheld = proxy.withheldBytes();
                break;
              }
              await delay(25);
            }
          } finally {
            proxy.disconnect();
          }
          const response = await pending;
          check(durableObserved && withheld > 0, 'Did not observe committed index and withheld response bytes');
          if (response.ok) throw new Error('COMMIT response unexpectedly reached client');
          actualRejection = true;
          throw response.error;
        },
      };
      try { await executeReviewedMigrationTransaction(port, path, migration); }
      catch (error) { lostAckOutcome = error; }
      check(durableObserved && withheld > 0 && actualRejection &&
        commitAttempts === 1 && lostAckOutcome instanceof MigrationCommitUncertainError,
        'Actual lost response did not yield single uncertain COMMIT outcome');
      check(await verdict(second) === 'shape-match' && await canAcquire() === true,
        'Confirmed DDL or lock state changed after response loss');
      const rows = (await second.query('SELECT * FROM public.roleplay_sessions ORDER BY id')).rows;
      check(JSON.stringify(rows) === JSON.stringify(originalRows), 'Lost response changed fixture rows');
      check((await first.query('SELECT 1 AS alive')).rows[0]?.alive === 1,
        'Unrelated fixture connection was interrupted');
    } finally {
      proxy.disconnect();
      try { await lostAckWriter?.end(); } catch { /* closed test socket */ }
      await proxy.close();
    }
    // Reset ONLY this disposable fixture, never as production reconciliation.
    await first.query('DROP INDEX public.roleplay_candidate_active_session_key');
    console.log('Reviewed migration runner verified: real withheld COMMIT response over loopback TCP, independently observed durable DDL and actual driver rejection.');

    onPhase('reviewed transaction boundary cases');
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
      const durable = mode === 'lost-ack' || mode === 'success';
      check(await indexPresent(second) === durable, 'Unexpected independently observed index state');
      check(await verdict(second) === (durable ? 'shape-match' : 'absent'),
        'Independent catalog evidence disagreed with fixture outcome');
      check(await canAcquire() === true, 'Migration transaction lock not released after completion');
      const rows = (await second.query('SELECT * FROM public.roleplay_sessions ORDER BY id')).rows;
      check(JSON.stringify(rows) === JSON.stringify(originalRows), 'Migration changed original fixture rows');
      // Only reset our disposable fixture so the acknowledged success path
      // starts without an index. Never do this as production reconciliation.
      if (mode === 'lost-ack') await first.query('DROP INDEX public.roleplay_candidate_active_session_key');
    }
    onPhase('candidate index catalog evidence');
    // Same-name impostors must not pass the catalog check. All DDL below
    // is rolled back in the disposable fixture; never repair production this way.
    await first.query('BEGIN');
    try {
      for (const wrongSql of [
        'CREATE INDEX roleplay_candidate_active_session_key ON public.roleplay_sessions (recruitment_candidate_id) WHERE ' + expectedWhere,
        "CREATE UNIQUE INDEX roleplay_candidate_active_session_key ON public.roleplay_sessions (recruitment_candidate_id) WHERE status = 'DRAFT'",
        'CREATE UNIQUE INDEX roleplay_candidate_active_session_key ON public.roleplay_sessions (id) WHERE ' + expectedWhere,
        'CREATE UNIQUE INDEX roleplay_candidate_active_session_key ON public.roleplay_sessions (recruitment_candidate_id) INCLUDE (id) WHERE ' + expectedWhere,
        'CREATE UNIQUE INDEX roleplay_candidate_active_session_key ON public.roleplay_sessions (recruitment_candidate_id)',
        'CREATE TABLE public.roleplay_candidate_active_session_key (id integer)',
      ]) {
        await first.query('SAVEPOINT ci_wrong_index');
        await first.query('DROP INDEX public.roleplay_candidate_active_session_key');
        await first.query(wrongSql);
        check(await verdict(first) === 'mismatch', 'Same-name incorrect object passed catalog evidence');
        await first.query('ROLLBACK TO SAVEPOINT ci_wrong_index');
        await first.query('RELEASE SAVEPOINT ci_wrong_index');
      }
    } finally { await first.query('ROLLBACK'); }
    check(await verdict(second) === 'shape-match', 'Correct index evidence not restored');
    console.log('Candidate index catalog evidence verified: independent predicate, absent/durable outcomes and six same-name impostors rejected.');

    onPhase('candidate migration history');
    // A history row is not proof of execution. Exercise only synthetic
    // metadata in this disposable database and roll back the entire fixture.
    check(await readCandidateMigrationHistory(second) === 'table-absent',
      'Unexpected existing migration history in disposable database');
    const reviewed = reviewedMigrationSources.find(entry => entry.path === path);
    check(reviewed, 'Reviewed checksum unavailable');
    await first.query('BEGIN');
    try {
      await first.query(`
        CREATE TABLE public._prisma_migrations (
          migration_name text NOT NULL,
          checksum text NOT NULL,
          started_at timestamptz NOT NULL DEFAULT now(),
          finished_at timestamptz,
          rolled_back_at timestamptz,
          applied_steps_count integer NOT NULL DEFAULT 0
        )
      `);
      const history = () => readCandidateMigrationHistory(first);
      const addHistory = (checksum: string, finished: boolean, rolledBack: boolean, steps: number,
        name = candidateMigrationName) => first.query(`
          INSERT INTO public._prisma_migrations
            (migration_name, checksum, finished_at, rolled_back_at, applied_steps_count)
          VALUES ($1, $2, CASE WHEN $3::boolean THEN now() END,
            CASE WHEN $4::boolean THEN now() END, $5)
        `, [name, checksum, finished, rolledBack, steps]);
      await addHistory(reviewed.sha256, true, false, 1, 'ci_unrelated_migration');
      check(await history() === 'no-record', 'Unrelated history accepted as candidate record');
      check(combineCandidateMigrationEvidence(await history(), await verdict(first)) === 'unresolved',
        'Catalog match alone must not corroborate history');
      for (const fixture of [
        ['wrong-checksum', true, false, 1],
        [reviewed.sha256, false, false, 0],
        [reviewed.sha256, true, true, 1],
        [reviewed.sha256, true, false, 0],
      ] as const) {
        await first.query('SAVEPOINT ci_history_case');
        await addHistory(fixture[0], fixture[1], fixture[2], fixture[3]);
        check(await history() === 'incomplete', 'Invalid candidate history was accepted');
        await first.query('ROLLBACK TO SAVEPOINT ci_history_case');
        await first.query('RELEASE SAVEPOINT ci_history_case');
      }
      await addHistory(reviewed.sha256, true, false, 1);
      check(await history() === 'finished-match', 'Matching synthetic history not recognized');
      check(combineCandidateMigrationEvidence(await history(), await verdict(first)) === 'corroborating-evidence',
        'Independent matching observations not corroborated');
      await first.query('SAVEPOINT ci_history_catalog');
      await first.query('DROP INDEX public.roleplay_candidate_active_session_key');
      check(combineCandidateMigrationEvidence(await history(), await verdict(first)) === 'unresolved',
        'History alone must not corroborate catalog');
      await first.query('ROLLBACK TO SAVEPOINT ci_history_catalog');
      await first.query('RELEASE SAVEPOINT ci_history_catalog');
      await addHistory(reviewed.sha256, true, false, 1);
      check(await history() === 'incomplete', 'Duplicate history was accepted');
    } finally { await first.query('ROLLBACK'); }
    check(await readCandidateMigrationHistory(second) === 'table-absent',
      'Synthetic history fixture leaked');
    check(await verdict(second) === 'shape-match', 'History rehearsal changed candidate index');
    console.log('Candidate migration history evidence verified on disposable PostgreSQL.');

    onPhase('candidate recovery snapshot');
    // Rehearse the combined recovery inspection on the independent observer.
    // The helper owns a read-only snapshot and never grants action authority.
    const inspect = (dbName = a.name, sql = migration, predicate = expectedPredicate) =>
      inspectCiCandidateRecoverySnapshot(second, dbName, sql, predicate);
    const assertBlocked = (snapshot: RecoverySnapshot, reason: RecoverySnapshot['reason']) =>
      check(snapshot.status === 'blocked' && snapshot.reason === reason &&
        snapshot.retryAuthorized === false && snapshot.mutationAuthorized === false,
        'Recovery snapshot did not fail closed');
    assertBlocked(await inspect(a.name, migration + '\n'), 'invalid-input');
    assertBlocked(await inspect(a.name, migration, ' '), 'invalid-input');
    const otherDbName = a.name === 'rp_upload_ci_000000000000'
      ? 'rp_upload_ci_111111111111' : 'rp_upload_ci_000000000000';
    assertBlocked(await inspect(otherDbName), 'identity-mismatch');
    await first.query('BEGIN');
    try {
      await first.query('SELECT pg_advisory_xact_lock(194, 20261105)');
      assertBlocked(await inspect(), 'migration-busy');
    } finally { await first.query('ROLLBACK'); }
    assertBlocked(await inspect(), 'evidence-incomplete');
    check(await canAcquire() === true, 'Recovery snapshot retained migration lock');

    // Committed synthetic history is visible to the independent snapshot.
    // Only the disposable fixture is changed; never repair real history.
    await first.query(`
      CREATE TABLE public._prisma_migrations (
        migration_name text NOT NULL, checksum text NOT NULL,
        started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
        rolled_back_at timestamptz, applied_steps_count integer NOT NULL
      )
    `);
    try {
      await first.query(`
        INSERT INTO public._prisma_migrations
          (migration_name, checksum, finished_at, applied_steps_count)
        VALUES ($1, $2, now(), 1)
      `, [candidateMigrationName, reviewed.sha256]);
      const matching = await inspect();
      check(matching.status === 'review-only' && matching.reason === 'corroborating-evidence' &&
        matching.index === 'shape-match' && matching.history === 'finished-match' &&
        matching.duplicateActiveCandidates === false &&
        matching.retryAuthorized === false && matching.mutationAuthorized === false,
        'Matching observations incorrectly authorized recovery or were not corroborated');
      // Conflicting catalog and data while the matching history remains.
      await first.query('DROP INDEX public.roleplay_candidate_active_session_key');
      await insert(first, 'ci_recovery_duplicate', 1, 'INVITED');
      const contradictory = await inspect();
      assertBlocked(contradictory, 'evidence-incomplete');
      check(contradictory.index === 'absent' && contradictory.history === 'finished-match' &&
        contradictory.duplicateActiveCandidates === true,
        'Recovery snapshot missed conflicting candidate data');
      await first.query("DELETE FROM public.roleplay_sessions WHERE id = 'ci_recovery_duplicate'");
      await first.query(migration);
      // Incompatible history is a read failure, not missing history.
      await first.query('ALTER TABLE public._prisma_migrations DROP COLUMN checksum');
      assertBlocked(await inspect(), 'read-failed');
    } finally {
      await first.query('DROP TABLE public._prisma_migrations');
    }
    check(await canAcquire() === true && await verdict(second) === 'shape-match',
      'Recovery inspection retained lock or altered index');
    const recoveredRows = (await second.query('SELECT * FROM public.roleplay_sessions ORDER BY id')).rows;
    check(JSON.stringify(recoveredRows) === JSON.stringify(originalRows),
      'Recovery snapshot rehearsal changed original fixture rows');
    console.log('Candidate recovery snapshot verified: identity, source checksum, contention, contradictions, read errors and no action authorization.');

    // Preserve the existing standalone historical-source test too.
    await first.query('DROP INDEX public.roleplay_candidate_active_session_key');
    await first.query(migration);
    console.log('Reviewed migration runner verified: shared transaction code, lock held before commit, late SQL error rollback, rejected real ROLLBACK command tag, simulated lost acknowledgement after durable COMMIT, and committed DDL visibility.');

    onPhase('active-session uniqueness');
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
