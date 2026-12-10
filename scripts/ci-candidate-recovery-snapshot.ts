import type { Client } from 'pg';
import { prepareReviewedMigrationSql } from './reviewed-migration-source';
import { classifyCandidateIndexEvidence, readCandidateIndexEvidence, type CandidateIndexVerdict } from './roleplay-candidate-index-evidence';
import { readCandidateMigrationHistory, type CandidateHistoryVerdict } from './roleplay-candidate-migration-history';

const migrationPath = 'prisma/migrations/20261026_roleplay_candidate_active_session_unique/migration.sql';
export type RecoverySnapshot = {
  status: 'blocked' | 'review-only';
  reason: 'invalid-input' | 'identity-mismatch' | 'migration-busy' | 'evidence-incomplete' | 'read-failed' | 'cleanup-failed' | 'corroborating-evidence';
  index?: CandidateIndexVerdict;
  history?: CandidateHistoryVerdict;
  duplicateActiveCandidates?: boolean;
  retryAuthorized: false;
  mutationAuthorized: false;
};

function report(reason: RecoverySnapshot['reason'], evidence: Pick<RecoverySnapshot, 'index' | 'history' | 'duplicateActiveCandidates'> = {}): RecoverySnapshot {
  return {
    ...evidence,
    status: reason === 'corroborating-evidence' ? 'review-only' : 'blocked',
    reason, retryAuthorized: false, mutationAuthorized: false,
  };
}

/**
 * Disposable CI rehearsal only. Caller owns a dedicated connected client
 * with no active transaction, and provides a separately reviewed predicate
 * and exact migration bytes. No repair, history writes, or retry permission.
 * A transaction advisory lock coordinates only cooperating runners; snapshot
 * evidence cannot prove all writers stopped or the historical commit outcome.
 */
export async function inspectCiCandidateRecoverySnapshot(
  client: Client,
  expectedDatabase: string,
  originalSql: string,
  expectedPredicate: string,
): Promise<RecoverySnapshot> {
  if (process.env.CI !== 'true' || process.env.NODE_ENV === 'production' ||
      !/^rp_upload_ci_[0-9a-f]{12}$/.test(expectedDatabase) || !expectedPredicate.trim()) {
    return report('invalid-input');
  }
  try { prepareReviewedMigrationSql(migrationPath, originalSql); }
  catch { return report('invalid-input'); }

  let started = false;
  let outcome = report('read-failed');
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    started = true;
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '2s'");
    // Do not allow row filtering to appear as a complete data observation.
    await client.query('SET LOCAL row_security = off');
    const identity = (await client.query<{ db: string; read_only: string; isolation: string }>(
      "SELECT current_database() AS db, current_setting('transaction_read_only') AS read_only, current_setting('transaction_isolation') AS isolation",
    )).rows[0];
    if (identity?.db !== expectedDatabase || identity.read_only !== 'on' || identity.isolation !== 'repeatable read') {
      outcome = report('identity-mismatch');
    } else {
      const lock = await client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_xact_lock(194, 20261105) AS acquired',
      );
      if (lock.rows.length !== 1 || lock.rows[0]?.acquired !== true) {
        outcome = report('migration-busy');
      } else {
        const index = classifyCandidateIndexEvidence(await readCandidateIndexEvidence(client), expectedPredicate);
        const history = await readCandidateMigrationHistory(client);
        // Return only existence of a conflicting group; no candidate IDs or rows.
        const invariant = await client.query<{ duplicate: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM public.roleplay_sessions
            WHERE recruitment_candidate_id IS NOT NULL
              AND status IN ('DRAFT','INVITED','STARTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW')
            GROUP BY recruitment_candidate_id HAVING count(*) > 1
          ) AS duplicate
        `);
        const duplicate = invariant.rows.length === 1 ? invariant.rows[0]?.duplicate : undefined;
        const evidence = { index, history, duplicateActiveCandidates: duplicate };
        outcome = report(index === 'shape-match' && history === 'finished-match' && duplicate === false
          ? 'corroborating-evidence' : 'evidence-incomplete', evidence);
      }
    }
  } catch {
    // Never expose provider errors, SQL payloads or connection information.
    outcome = report('read-failed');
  } finally {
    if (started) {
      try {
        const result = await client.query('ROLLBACK');
        if (result.command !== 'ROLLBACK') outcome = report('cleanup-failed');
      } catch { outcome = report('cleanup-failed'); }
    }
  }
  return outcome;
}
