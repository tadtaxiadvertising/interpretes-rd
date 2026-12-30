import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import {
  QuickLogIdempotencyConflictError,
  QuickLogIdempotencyRetryableError,
  writeQuickLogIdempotently,
  type QuickLogIdempotencyAdapter,
  type QuickLogIdempotencyTransaction,
} from '../src/lib/isolated-quick-log-writer';
import type { ExistingQuickLogKey, QuickLogSubmission } from '../src/lib/call-submission-idempotency';

const target = readRoleplayCreationCiTarget(process.env);
const pool = new Pool({ ...target, max: 8 });
const syntheticExternalId = `ci-quicklog-${randomUUID()}`;
const actorIds: number[] = [];
let stagedSchemaInstalled = false;
let serializationFailures = 0;
let keyUniqueConflicts = 0;

function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(`Synthetic Quick Log PostgreSQL assertion failed: ${label}`);
}

function keyRow(row: Record<string, unknown> | undefined): ExistingQuickLogKey | null {
  if (!row) return null;
  return {
    interpreterId: Number(row.interpreter_id),
    requestKey: String(row.request_key),
    source: String(row.source),
    payloadSha256: String(row.payload_sha256),
    callSessionId: Number(row.call_session_id),
  };
}

function p2002(error: unknown): Error & { code: string } {
  const converted = new Error('Synthetic idempotency key uniqueness conflict') as Error & { code: string };
  converted.code = 'P2002';
  Object.defineProperty(converted, 'cause', { value: error, enumerable: false });
  return converted;
}

class RealPgQuickLogAdapter implements QuickLogIdempotencyAdapter {
  constructor(
    private readonly db: Pool,
    private readonly fault?: 'after_call' | 'after_production_update' | 'before_mapping' | 'other_unique',
    private readonly uniqueCollisionSessionId?: number,
    private readonly mappingBarrier?: () => Promise<void>,
  ) {}

  async transactionSerializable<T>(work: (tx: QuickLogIdempotencyTransaction) => Promise<T>): Promise<T> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      const tx = this.transaction(client);
      const result = await work(tx);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (error && typeof error === 'object' && 'code' in error && error.code === '40001') {
        serializationFailures += 1;
        const normalized = new Error('Synthetic serialization conflict') as Error & { code: string };
        normalized.code = 'P2034';
        throw normalized;
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async findMappingAfterRollback(interpreterId: number, requestKey: string): Promise<ExistingQuickLogKey | null> {
    const result = await this.db.query(
      `SELECT interpreter_id, request_key, source, payload_sha256, call_session_id
       FROM public.call_submission_keys WHERE interpreter_id=$1 AND request_key=$2`,
      [interpreterId, requestKey],
    );
    return keyRow(result.rows[0]);
  }

  async hasExpectedCallSessionAfterRollback(callSessionId: number, interpreterId: number): Promise<boolean> {
    const result = await this.db.query(
      'SELECT 1 FROM public.call_sessions WHERE id=$1 AND interpreter_id=$2',
      [callSessionId, interpreterId],
    );
    return result.rowCount === 1;
  }

  private transaction(client: PoolClient): QuickLogIdempotencyTransaction {
    return {
      findMapping: async (interpreterId, requestKey) => {
        const result = await client.query(
          `SELECT interpreter_id, request_key, source, payload_sha256, call_session_id
           FROM public.call_submission_keys WHERE interpreter_id=$1 AND request_key=$2`,
          [interpreterId, requestKey],
        );
        await this.mappingBarrier?.();
        return keyRow(result.rows[0]);
      },
      hasExpectedCallSession: async (callSessionId, interpreterId) => {
        const result = await client.query(
          'SELECT 1 FROM public.call_sessions WHERE id=$1 AND interpreter_id=$2',
          [callSessionId, interpreterId],
        );
        return result.rowCount === 1;
      },
      createAccountingBundle: async (payload) => {
        const session = await client.query<{ id: number }>(
          `INSERT INTO public.call_sessions
             (interpreter_id, started_at, ended_at, duration_seconds, tariff_snapshot, call_cost, notes)
           VALUES ($1, clock_timestamp() - ($2::integer * interval '1 second'), clock_timestamp(),
                   $2, 0.25, ($2::numeric / 60) * 0.25, 'synthetic idempotency integration')
           RETURNING id`,
          [payload.interpreterId, payload.durationSeconds],
        );
        const callSessionId = session.rows[0]?.id;
        check(Number.isSafeInteger(callSessionId) && Number(callSessionId) > 0, 'call session returned');
        if (this.fault === 'after_call') throw new Error('Synthetic fault after call insert');

        const existing = await client.query<{
          id: number; interpreted_minutes: number | null; calls_attended: number | null;
          is_settled: boolean | null; payroll_record_id: string | null;
        }>(
          `SELECT id, interpreted_minutes, calls_attended, is_settled, payroll_record_id
           FROM public.production_logs
           WHERE interpreter_id=$1 AND date=CURRENT_DATE
           ORDER BY id LIMIT 1 FOR UPDATE`,
          [payload.interpreterId],
        );
        const minutes = Math.floor(payload.durationSeconds / 60);
        let productionLogId: number;
        const current = existing.rows[0];
        if (current) {
          if (current.is_settled || current.payroll_record_id) {
            throw new Error('Synthetic fixture unexpectedly references locked production');
          }
          const updated = await client.query<{ id: number }>(
            `UPDATE public.production_logs
             SET interpreted_minutes=COALESCE(interpreted_minutes,0)+$2,
                 calls_attended=COALESCE(calls_attended,0)+1
             WHERE id=$1 AND is_settled=false RETURNING id`,
            [current.id, minutes],
          );
          check(updated.rowCount === 1, 'existing production log updated once');
          productionLogId = updated.rows[0]!.id;
        } else {
          const created = await client.query<{ id: number }>(
            `INSERT INTO public.production_logs
               (interpreter_id, date, interpreted_minutes, calls_attended, status, observaciones, adherence)
             VALUES ($1, CURRENT_DATE, $2, 1, 'Completed', 'synthetic idempotency integration', 100)
             RETURNING id`,
            [payload.interpreterId, minutes],
          );
          productionLogId = created.rows[0]!.id;
        }
        if (this.fault === 'after_production_update') throw new Error('Synthetic fault after production update');

        await client.query(
          `INSERT INTO public.call_production_entries
             (call_session_id, interpreter_id, production_date, interpreted_minutes, calls_attended, production_log_id)
           VALUES ($1, $2, CURRENT_DATE, $3, 1, $4)`,
          [callSessionId, payload.interpreterId, minutes, productionLogId],
        );
        return { callSessionId: Number(callSessionId) };
      },
      insertMapping: async (mapping) => {
        if (this.fault === 'before_mapping') throw new Error('Synthetic fault before mapping insert');
        if (this.fault === 'other_unique') {
          await client.query(
            `INSERT INTO public.call_submission_keys
              (interpreter_id, request_key, source, payload_sha256, call_session_id)
             VALUES ($1, $2, $3, $4, $5)`,
            [mapping.interpreterId, randomUUID(), mapping.source, mapping.payloadSha256,
              this.uniqueCollisionSessionId],
          );
        }
        try {
          await client.query(
            `INSERT INTO public.call_submission_keys
              (interpreter_id, request_key, source, payload_sha256, call_session_id)
             VALUES ($1, $2, $3, $4, $5)`,
            [mapping.interpreterId, mapping.requestKey, mapping.source,
              mapping.payloadSha256, mapping.callSessionId],
          );
        } catch (error) {
          const pgError = error as { code?: string; constraint?: string };
          if (pgError.code === '23505' && pgError.constraint === 'call_submission_keys_pkey') {
            keyUniqueConflicts += 1;
            throw p2002(error);
          }
          throw error;
        }
      },
    };
  }
}

function barrierForTwo(): () => Promise<void> {
  let count = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
  return async () => {
    count += 1;
    if (count === 2) release();
    if (count <= 2) await gate;
  };
}

async function counts(interpreterId: number) {
  const result = await pool.query<{
    sessions: number; logs: number; ledger: number; mappings: number;
    minutes: number; calls: number;
  }>(
    `SELECT
       (SELECT count(*)::int FROM public.call_sessions WHERE interpreter_id=$1) AS sessions,
       (SELECT count(*)::int FROM public.production_logs WHERE interpreter_id=$1) AS logs,
       (SELECT count(*)::int FROM public.call_production_entries WHERE interpreter_id=$1) AS ledger,
       (SELECT count(*)::int FROM public.call_submission_keys WHERE interpreter_id=$1) AS mappings,
       COALESCE((SELECT sum(interpreted_minutes)::int FROM public.production_logs WHERE interpreter_id=$1),0) AS minutes,
       COALESCE((SELECT sum(calls_attended)::int FROM public.production_logs WHERE interpreter_id=$1),0) AS calls`,
    [interpreterId],
  );
  return result.rows[0]!;
}

async function createInterpreter(): Promise<number> {
  const result = await pool.query<{ id: number }>(
    `INSERT INTO public.interpreters (external_id, name, tariff_per_minute)
     VALUES ($1, 'CI synthetic Quick Log', 0.25) RETURNING id`,
    [`${syntheticExternalId}-${actorIds.length + 1}`],
  );
  const id = result.rows[0]?.id;
  check(Number.isSafeInteger(id) && Number(id) > 0, 'synthetic interpreter created');
  actorIds.push(Number(id));
  return Number(id);
}

async function main() {
  const before = await pool.query<{ present: boolean }>(
    "SELECT to_regclass('public.call_submission_keys') IS NOT NULL AS present",
  );
  check(before.rows[0]?.present === false, 'staged idempotency table absent before integration');
  const baseSql = await readFile(resolve(process.cwd(), 'docs/operations/staged-sql/call-submission-idempotency.sql'), 'utf8');
  const ownershipSql = await readFile(resolve(process.cwd(), 'docs/operations/staged-sql/call-submission-session-ownership.sql'), 'utf8');
  stagedSchemaInstalled = true;
  await pool.query(baseSql);
  await pool.query(ownershipSql);

  const interpreterId = await createInterpreter();
  const payload: QuickLogSubmission = { interpreterId, source: 'quick_log_action', durationSeconds: 125 };
  const sameKey = randomUUID();
  const adapter = new RealPgQuickLogAdapter(pool);
  const first = await writeQuickLogIdempotently(adapter, sameKey, payload);
  assert.equal(first.kind, 'CREATED');
  assert.deepEqual(await counts(interpreterId), {
    sessions: 1, logs: 1, ledger: 1, mappings: 1, minutes: 2, calls: 1,
  });
  const replay = await writeQuickLogIdempotently(adapter, sameKey, payload);
  assert.deepEqual(replay, { kind: 'REPLAY', callSessionId: first.callSessionId });
  await assert.rejects(
    writeQuickLogIdempotently(adapter, sameKey, { ...payload, durationSeconds: 126 }),
    QuickLogIdempotencyConflictError,
  );
  assert.deepEqual(await counts(interpreterId), {
    sessions: 1, logs: 1, ledger: 1, mappings: 1, minutes: 2, calls: 1,
  });

  const distinct = await writeQuickLogIdempotently(adapter, randomUUID(), payload);
  assert.equal(distinct.kind, 'CREATED');
  assert.deepEqual(await counts(interpreterId), {
    sessions: 2, logs: 1, ledger: 2, mappings: 2, minutes: 4, calls: 2,
  });
  const differentIdentityId = await createInterpreter();
  const differentIdentity = await writeQuickLogIdempotently(adapter, sameKey, {
    ...payload, interpreterId: differentIdentityId,
  });
  assert.equal(differentIdentity.kind, 'CREATED');
  assert.deepEqual(await counts(differentIdentityId), {
    sessions: 1, logs: 1, ledger: 1, mappings: 1, minutes: 2, calls: 1,
  });

  for (const fault of ['after_call', 'after_production_update', 'before_mapping'] as const) {
    const beforeFault = await counts(interpreterId);
    await assert.rejects(writeQuickLogIdempotently(
      new RealPgQuickLogAdapter(pool, fault), randomUUID(), payload,
    ));
    assert.deepEqual(await counts(interpreterId), beforeFault);
  }

  const unrelatedKey = randomUUID();
  const beforeUnique = await counts(interpreterId);
  const unrelated = await writeQuickLogIdempotently(
    new RealPgQuickLogAdapter(pool, 'other_unique', first.callSessionId), unrelatedKey, payload,
  ).catch((error: unknown) => error);
  // The real non-mapping UNIQUE violation must remain a PostgreSQL 23505 and
  // must not be converted into a replay. Its surrounding test tx is rolled back.
  check(unrelated instanceof Error && (unrelated as Error & { code?: string }).code === '23505',
    'unrelated unique violation not treated as replay');
  assert.deepEqual(await counts(interpreterId), beforeUnique);

  const concurrentInterpreterId = await createInterpreter();
  const concurrentPayload: QuickLogSubmission = {
    interpreterId: concurrentInterpreterId, source: 'quick_log_api', durationSeconds: 181,
  };
  const concurrentKey = randomUUID();
  const concurrentAdapter = new RealPgQuickLogAdapter(pool, undefined, undefined, barrierForTwo());
  const concurrentResults = await Promise.all([
    writeQuickLogIdempotently(concurrentAdapter, concurrentKey, concurrentPayload),
    writeQuickLogIdempotently(concurrentAdapter, concurrentKey, concurrentPayload),
  ]);
  assert.deepEqual(concurrentResults.map((result) => result.kind).sort(), ['CREATED', 'REPLAY']);
  assert.equal(new Set(concurrentResults.map((result) => result.callSessionId)).size, 1);
  assert.deepEqual(await counts(concurrentInterpreterId), {
    sessions: 1, logs: 1, ledger: 1, mappings: 1, minutes: 3, calls: 1,
  });

  const conflictingRaceInterpreterId = await createInterpreter();
  const conflictingRaceKey = randomUUID();
  const conflictingRacePayload: QuickLogSubmission = {
    interpreterId: conflictingRaceInterpreterId, source: 'quick_log_api', durationSeconds: 180,
  };
  const conflictingRaceAdapter = new RealPgQuickLogAdapter(pool, undefined, undefined, barrierForTwo());
  const conflictingRace = await Promise.allSettled([
    writeQuickLogIdempotently(conflictingRaceAdapter, conflictingRaceKey, conflictingRacePayload),
    writeQuickLogIdempotently(conflictingRaceAdapter, conflictingRaceKey, {
      ...conflictingRacePayload, durationSeconds: 181,
    }),
  ]);
  check(conflictingRace.filter(result => result.status === 'fulfilled').length === 1,
    'concurrent conflicting payload has one durable winner');
  check(conflictingRace.some(result => result.status === 'rejected' &&
    result.reason instanceof QuickLogIdempotencyConflictError),
  'concurrent losing payload is rejected as a conflict');
  assert.deepEqual(await counts(conflictingRaceInterpreterId), {
    sessions: 1, logs: 1, ledger: 1, mappings: 1, minutes: 3, calls: 1,
  });

  let exhaustedAttempts = 0;
  const exhaustedAdapter: QuickLogIdempotencyAdapter = {
    async transactionSerializable() {
      exhaustedAttempts += 1;
      const error = new Error('Synthetic serialization conflict') as Error & { code: string };
      error.code = 'P2034';
      throw error;
    },
    async findMappingAfterRollback() { return null; },
    async hasExpectedCallSessionAfterRollback() { return false; },
  };
  await assert.rejects(writeQuickLogIdempotently(exhaustedAdapter, randomUUID(), payload),
    QuickLogIdempotencyRetryableError);
  assert.equal(exhaustedAttempts, 3);

  const restartInterpreterId = await createInterpreter();
  const restartPayload: QuickLogSubmission = {
    interpreterId: restartInterpreterId, source: 'quick_log_api', durationSeconds: 61,
  };
  const restartKey = randomUUID();
  let committedSessionId = 0;
  await assert.rejects(async () => {
    const committed = await writeQuickLogIdempotently(adapter, restartKey, restartPayload);
    committedSessionId = committed.callSessionId;
    throw new Error('Synthetic response lost after committed transaction');
  }, /Synthetic response lost/);
  await pool.end();
  const restartedPool = new Pool({ ...target, max: 4 });
  try {
    const afterRestart = await writeQuickLogIdempotently(new RealPgQuickLogAdapter(restartedPool), restartKey, restartPayload);
    assert.deepEqual(afterRestart, { kind: 'REPLAY', callSessionId: committedSessionId });
    const final = await restartedPool.query<{ sessions: number; entries: number; mappings: number }>(
      `SELECT
        (SELECT count(*)::int FROM public.call_sessions WHERE interpreter_id=$1) AS sessions,
        (SELECT count(*)::int FROM public.call_production_entries WHERE interpreter_id=$1) AS entries,
        (SELECT count(*)::int FROM public.call_submission_keys WHERE interpreter_id=$1) AS mappings`,
      [restartInterpreterId],
    );
    assert.deepEqual(final.rows[0], { sessions: 1, entries: 1, mappings: 1 });
  } finally {
    // Clean only these synthetic fixture rows and the staged table in this
    // target explicitly constrained to loopback and the disposable DB name.
    for (const id of actorIds) {
      await restartedPool.query('DELETE FROM public.call_production_entries WHERE interpreter_id=$1', [id]);
      await restartedPool.query('DELETE FROM public.call_submission_keys WHERE interpreter_id=$1', [id]);
      await restartedPool.query('DELETE FROM public.call_sessions WHERE interpreter_id=$1', [id]);
      await restartedPool.query('DELETE FROM public.production_logs WHERE interpreter_id=$1', [id]);
      await restartedPool.query('DELETE FROM public.interpreters WHERE id=$1', [id]);
    }
    await restartedPool.query('DROP TABLE public.call_submission_keys');
    await restartedPool.query('DROP INDEX public.ux_call_sessions_id_interpreter_for_idempotency');
    await restartedPool.end();
    stagedSchemaInstalled = false;
  }
  console.log('Quick Log PostgreSQL integration passed, including a fresh Pool, conflicting concurrent payload, bounded retry contract, rollback and durable replay.');
  console.log(`Observed SQLSTATE 40001 count: ${serializationFailures}.`);
  console.log(`Observed idempotency primary-key races: ${keyUniqueConflicts}.`);
}

void main().catch(async (error: unknown) => {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : 'synthetic-assertion';
  console.error(`Quick Log idempotency PostgreSQL integration failed (${code}).`);
  if (stagedSchemaInstalled) {
    for (const id of actorIds) {
      await pool.query('DELETE FROM public.call_production_entries WHERE interpreter_id=$1', [id]).catch(() => undefined);
      await pool.query('DELETE FROM public.call_submission_keys WHERE interpreter_id=$1', [id]).catch(() => undefined);
      await pool.query('DELETE FROM public.call_sessions WHERE interpreter_id=$1', [id]).catch(() => undefined);
      await pool.query('DELETE FROM public.production_logs WHERE interpreter_id=$1', [id]).catch(() => undefined);
      await pool.query('DELETE FROM public.interpreters WHERE id=$1', [id]).catch(() => undefined);
    }
    await pool.query('DROP TABLE IF EXISTS public.call_submission_keys').catch(() => undefined);
    await pool.query('DROP INDEX IF EXISTS public.ux_call_sessions_id_interpreter_for_idempotency').catch(() => undefined);
  }
  await pool.end().catch(() => undefined);
  process.exitCode = 1;
});
