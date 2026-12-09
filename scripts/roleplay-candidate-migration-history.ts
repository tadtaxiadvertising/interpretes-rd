import type { Client } from 'pg';
import { reviewedMigrationSources } from './reviewed-migration-source';
import type { CandidateIndexVerdict } from './roleplay-candidate-index-evidence';

export const candidateMigrationName = '20261026_roleplay_candidate_active_session_unique';
const reviewed = reviewedMigrationSources.find(
  entry => entry.path === 'prisma/migrations/' + candidateMigrationName + '/migration.sql',
);
export type CandidateHistoryVerdict =
  'table-absent' | 'no-record' | 'finished-match' | 'incomplete' | 'unresolved';

export type CandidateHistoryEvidence = {
  total: number;
  finished_match: number;
};

/** Only aggregate counts for one fixed migration and exact reviewed checksum.
 * Caller must establish identity and a stable, authorized snapshot. A missing
 * or inaccessible history relation is not evidence of nonexecution.
 * Query errors propagate: never convert access/schema failures to absence.
 */
export async function readCandidateMigrationHistory(
  client: Pick<Client, 'query'>,
): Promise<CandidateHistoryVerdict> {
  if (!reviewed) return 'unresolved';
  const relation = await client.query<{ present: boolean; ordinary: boolean | null }>(`
    SELECT c.oid IS NOT NULL AS present, c.relkind = 'r' AS ordinary
    FROM (SELECT 1) AS anchor
    LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
    LEFT JOIN pg_catalog.pg_class c
      ON c.relnamespace = n.oid AND c.relname = '_prisma_migrations'
  `);
  if (relation.rows.length !== 1) return 'unresolved';
  const row = relation.rows[0];
  if (row.present === false) return 'table-absent';
  if (row.present !== true || row.ordinary !== true) return 'unresolved';
  // No ids, logs, timestamps, individual checksums or application rows returned.
  const result = await client.query<CandidateHistoryEvidence>(`
    SELECT count(*)::int AS total,
      count(*) FILTER (WHERE checksum = $2
        AND finished_at IS NOT NULL AND rolled_back_at IS NULL
        AND started_at IS NOT NULL AND finished_at >= started_at
        AND applied_steps_count = 1)::int AS finished_match
    FROM public._prisma_migrations
    WHERE migration_name = $1
  `, [candidateMigrationName, reviewed.sha256]);
  return classifyCandidateMigrationHistory(result.rows.length === 1 ? result.rows[0] : undefined);
}

export function classifyCandidateMigrationHistory(
  evidence: CandidateHistoryEvidence | undefined,
): CandidateHistoryVerdict {
  if (!evidence || !Number.isSafeInteger(evidence.total) ||
      !Number.isSafeInteger(evidence.finished_match) || evidence.total < 0 ||
      evidence.finished_match < 0 || evidence.finished_match > evidence.total) return 'unresolved';
  if (evidence.total === 0) return 'no-record';
  return evidence.total === 1 && evidence.finished_match === 1 ? 'finished-match' : 'incomplete';
}

/** A matching record and index are corroborating observations only, not a
 * transaction receipt, authorization, or a verdict that a migration ran.
 * All other combinations require independent reconciliation.
 */
export function combineCandidateMigrationEvidence(
  history: CandidateHistoryVerdict,
  index: CandidateIndexVerdict,
): 'corroborating-evidence' | 'unresolved' {
  return history === 'finished-match' && index === 'shape-match'
    ? 'corroborating-evidence' : 'unresolved';
}
