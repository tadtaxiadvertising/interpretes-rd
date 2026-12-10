import type { Client, QueryResult } from 'pg';
import { randomBytes } from 'node:crypto';

type RawReferenceRow = { key: string; kind: string; value: string | null };
type ReferenceRow = Readonly<{ rowKey: string; kind: 'path' | 'url'; value: string }>;
type ReferencePage = Readonly<{
  scopeId: string; snapshotId: string; after: string | null;
  nextCursor: string | null; rows: readonly ReferenceRow[];
}>;
type Snapshot = Readonly<{
  references: Readonly<{ scopeId: string; snapshotId: string; expectedCount: number }>;
  referencePages: readonly ReferencePage[];
  referenceCoverageComplete: false;
  deletionAuthorized: false;
  mutationAuthorized: false;
}>;

// Exact known relational columns only. Staged tables, JSON metadata,
// detached references and other consumers require separate enumeration.
const fields = [
  ['roleplay_sessions', 'base_audio_url', 'url'],
  ['roleplay_sessions', 'base_audio_path', 'path'],
  ['roleplay_sessions', 'recorded_audio_url', 'url'],
  ['roleplay_scenarios', 'base_audio_url', 'url'],
  ['roleplay_responses', 'source_audio_url', 'url'],
  ['roleplay_responses', 'source_audio_path', 'path'],
  ['roleplay_responses', 'processed_audio_url', 'url'],
  ['roleplay_responses', 'processed_audio_path', 'path'],
  ['roleplay_audio_jobs', 'source_audio_path', 'path'],
] as const;
const limit = 100000;
const maximumValueBytes = 16 * 1024 * 1024;

// Count per column independently of the UNION ALL and its cursor predicates.
// Identifiers are module constants, never input from the caller.
const countSql = 'SELECT (' + fields.map(([table, column]) =>
  '(SELECT count(' + column + ') FROM public.' + table + ')').join(' + ') + ')::text AS total';
const rowsSql = fields.map(([table, column, kind], index) =>
  "SELECT '" + String(index).padStart(2, '0') + "-' || encode(convert_to(id, 'UTF8'), 'hex') AS key, '" +
  kind + "' AS kind, CASE WHEN octet_length(" + column + ") <= 8192 THEN " + column +
  ' END AS value FROM public.' + table + ' WHERE ' + column + ' IS NOT NULL').join(' UNION ALL ');

/**
 * Disposable CI only: caller supplies an exclusive connected local client
 * with no open transaction, on a freshly created fixture database. No
 * production entrypoint. The optional hook is solely for concurrent tests.
 * Returned rows can contain signed URLs; keep them in memory only.
 */
export async function collectCiAudioReferenceSnapshot(
  client: Client, expectedDatabase: string, scopeId: string, pageSize = 1000,
  afterCount?: () => Promise<void>,
): Promise<Snapshot> {
  if (process.env.CI !== 'true' || process.env.NODE_ENV === 'production' ||
      !/^rp_ref_ci_[0-9a-f]{12}$/.test(expectedDatabase) ||
      typeof scopeId !== 'string' || scopeId.length !== 64 || /[^a-f0-9]/.test(scopeId) ||
      !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
    throw new Error('Disposable reference snapshot required');
  }
  // Verify target before starting a transaction; explicit CI connection
  // parameters and a new database are the caller's additional safeguards.
  const target = await client.query<{ name: string }>('SELECT current_database() AS name');
  if (target.rows.length !== 1 || target.rows[0].name !== expectedDatabase)
    throw new Error('Reference snapshot target mismatch');

  let started = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    started = true;
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query('SET LOCAL row_security = off');
    const mode = await client.query<{ ro: string; isolation: string }>(
      "SELECT current_setting('transaction_read_only') AS ro, current_setting('transaction_isolation') AS isolation",
    );
    if (mode.rows.length !== 1 || mode.rows[0].ro !== 'on' || mode.rows[0].isolation !== 'repeatable read')
      throw new Error('Reference snapshot mode mismatch');

    const counts = await client.query<{ total: string }>(countSql);
    const total = Number(counts.rows[0]?.total);
    if (counts.rows.length !== 1 || !Number.isSafeInteger(total) || total < 0 ||
        total > limit || total > pageSize * 100) throw new Error('Reference count exceeds bounds');
    const snapshotId = randomBytes(32).toString('hex');
    const references = Object.freeze({ scopeId, snapshotId, expectedCount: total });
    await afterCount?.();
    const pages: ReferencePage[] = [];
    let cursor: string | null = null;
    let seen = 0;
    let valueBytes = 0;
    for (let page = 0; page < 100; page++) {
      const batch: QueryResult<RawReferenceRow> = await client.query<RawReferenceRow>(
        'SELECT key, kind, value FROM (' + rowsSql + ') AS refs ' +
        'WHERE ($1::text IS NULL OR key COLLATE "C" > $1::text COLLATE "C") ' +
        'ORDER BY key COLLATE "C" LIMIT $2', [cursor, pageSize + 1],
      );
      const after: string | null = cursor;
      const last = batch.rows.length <= pageSize;
      const rows: ReferenceRow[] = [];
      const pageRows: RawReferenceRow[] = batch.rows.slice(0, pageSize);
      for (const row of pageRows) {
        if (typeof row.key !== 'string' || row.key.length > 512 ||
            !/^[0-9]{2}-[0-9a-f]+$/.test(row.key) ||
            (cursor !== null && row.key <= cursor) ||
            (row.kind !== 'path' && row.kind !== 'url') ||
            typeof row.value !== 'string' || row.value.length < 1 || row.value.length > 8192)
          throw new Error('Invalid reference row');
        valueBytes += Buffer.byteLength(row.value, 'utf8');
        if (valueBytes > maximumValueBytes) throw new Error('Reference payload exceeds bounds');
        rows.push(Object.freeze({ rowKey: row.key, kind: row.kind, value: row.value }));
        cursor = row.key;
        if (++seen > total) throw new Error('Reference count mismatch');
      }
      if (rows.length === 0 && !(page === 0 && last && total === 0))
        throw new Error('Unexpected empty reference page');
      pages.push(Object.freeze({ scopeId, snapshotId, after, nextCursor: last ? null : cursor,
        rows: Object.freeze(rows) }));
      if (last) {
        if (seen !== total) throw new Error('Reference count mismatch');
        return Object.freeze({ references, referencePages: Object.freeze(pages),
          referenceCoverageComplete: false, deletionAuthorized: false, mutationAuthorized: false });
      }
    }
    throw new Error('Reference pagination exceeds bounds');
  } catch {
    // SQL errors may contain private values. Do not propagate them.
    throw new Error('Reference snapshot unresolved');
  } finally {
    if (started) {
      try {
        if ((await client.query('ROLLBACK')).command !== 'ROLLBACK') throw new Error();
      } catch {
        // Never deliver evidence if cleanup is uncertain. Caller closes client.
        throw new Error('Reference snapshot cleanup failed');
      }
    }
  }
}
