import type { Client } from 'pg';

export const candidateActiveIndexName = 'roleplay_candidate_active_session_key';
export type CandidateIndexEvidence = {
  table_present: boolean;
  object_present: boolean;
  shape_matches: boolean | null;
  predicate: string | null;
};

export type CandidateIndexVerdict = 'absent' | 'shape-match' | 'mismatch' | 'unresolved';

/**
 * Catalog metadata only. No user rows, DDL or migration history are read or
 * written. The caller must establish database identity and a stable snapshot.
 * The optional name is for an independently reviewed disposable reference.
 */
export async function readCandidateIndexEvidence(
  client: Pick<Client, 'query'>,
  name = candidateActiveIndexName,
): Promise<CandidateIndexEvidence | undefined> {
  const result = await client.query<CandidateIndexEvidence>(`
    SELECT tbl.oid IS NOT NULL AS table_present,
      idx.oid IS NOT NULL AS object_present,
      (
        tbl.relkind = 'r' AND idx.relkind = 'i'
        AND i.indrelid = tbl.oid
        AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive AND i.indimmediate
        AND i.indnkeyatts = 1 AND i.indnatts = 1
        AND i.indexprs IS NULL AND i.indpred IS NOT NULL
        AND a.attname = 'recruitment_candidate_id' AND NOT a.attisdropped
        AND a.atttypid = 'pg_catalog.int4'::pg_catalog.regtype
        AND am.amname = 'btree' AND opc.opcname = 'int4_ops' AND opns.nspname = 'pg_catalog'
        AND i.indoption[0] = 0 AND i.indcollation[0] = 0
      ) AS shape_matches,
      pg_catalog.pg_get_expr(i.indpred, i.indrelid, false) AS predicate
    FROM (SELECT 1) AS anchor
    LEFT JOIN pg_catalog.pg_namespace ns ON ns.nspname = 'public'
    LEFT JOIN pg_catalog.pg_class tbl ON tbl.relnamespace = ns.oid AND tbl.relname = 'roleplay_sessions'
    LEFT JOIN pg_catalog.pg_class idx ON idx.relnamespace = ns.oid AND idx.relname = $1
    LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = idx.oid
    LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
    LEFT JOIN pg_catalog.pg_am am ON am.oid = idx.relam
    LEFT JOIN pg_catalog.pg_opclass opc ON opc.oid = i.indclass[0]
    LEFT JOIN pg_catalog.pg_namespace opns ON opns.oid = opc.opcnamespace
  `, [name]);
  return result.rows.length === 1 ? result.rows[0] : undefined;
}

/**
 * Compare against an independently reviewed predicate baseline, deparsed
 * under equivalent PostgreSQL version, type definitions and search_path.
 * Shape-match is NOT proof of migration execution, history or authorization.
 * Never use the observed target predicate as its own reference baseline.
 */
export function classifyCandidateIndexEvidence(
  evidence: CandidateIndexEvidence | undefined,
  expectedPredicate: string,
): CandidateIndexVerdict {
  if (!evidence || evidence.table_present !== true) return 'unresolved';
  if (evidence.object_present === false) return 'absent';
  if (evidence.object_present !== true || !expectedPredicate.trim()) return 'unresolved';
  return evidence.shape_matches === true && evidence.predicate === expectedPredicate
    ? 'shape-match' : 'mismatch';
}
