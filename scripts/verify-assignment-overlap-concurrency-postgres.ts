import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import prisma from '../src/lib/prisma';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';

let phase = 'startup';
async function main() {
  const target = readRoleplayCreationCiTarget(process.env);
  const observer = new Client(target);
  const first = new Client(target);
  const second = new Client(target);
  const externalId = `ci-assignment-race-${randomUUID()}`;
  const accountName = `__ci_assignment_race_${randomUUID()}`;
  let interpreterId: number | undefined;
  let accountId: number | undefined;
  let firstOpen = false;
  let secondOpen = false;
  try {
    const interpreter = await prisma.interpreter.create({
      data: { externalId, name: 'Synthetic assignment race', tariffPerMinute: 0 },
      select: { id: true },
    });
    interpreterId = interpreter.id;
    const account = await prisma.account.create({ data: { name: accountName }, select: { id: true } });
    accountId = account.id;
    phase = 'server identity';
    await observer.connect();
    const identity = await observer.query<{ database: string; port: number; version: string }>(
      `SELECT current_database() AS database, inet_server_port() AS port,
              current_setting('server_version_num') AS version`,
    );
    assert.equal(identity.rows[0]?.database, target.database);
    assert.equal(identity.rows[0]?.port, target.port);
    assert.match(identity.rows[0]?.version ?? '', /^(?:16|17)/);
    let constraint = await observer.query<{ definition: string }>(
      `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
       WHERE conrelid='public.interpreter_account_assignments'::regclass
         AND conname='assignments_no_overlap' AND convalidated`,
    );
    if (constraint.rowCount === 0) {
      // Prisma db push does not represent this PostgreSQL exclusion constraint.
      // Recreate the exact migration DDL only in the guarded disposable database.
      await observer.query('CREATE EXTENSION IF NOT EXISTS btree_gist');
      await observer.query(`ALTER TABLE public.interpreter_account_assignments
        ADD CONSTRAINT assignments_no_overlap EXCLUDE USING gist (
          interpreter_id WITH =,
          account_id WITH =,
          daterange(starts_at, COALESCE(ends_at + 1, 'infinity'::date), '[)') WITH &&
        )`);
      constraint = await observer.query<{ definition: string }>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
         WHERE conrelid='public.interpreter_account_assignments'::regclass
           AND conname='assignments_no_overlap' AND convalidated`,
      );
    }
    assert.equal(constraint.rowCount, 1);
    phase = 'constraint semantics';
    const definition = constraint.rows[0]!.definition.replace(/\s+/g, ' ').toLowerCase();
    assert.match(definition, /exclude using gist/);
    assert.match(definition, /daterange\(starts_at, coalesce\(\(ends_at \+ 1\), 'infinity'::date\), '\[\)'::text\) with &&/);

    await first.connect();
    await second.connect();
    phase = 'concurrent transactions';
    await first.query('BEGIN');
    firstOpen = true;
    await first.query(
      `INSERT INTO public.interpreter_account_assignments
       (interpreter_id,account_id,starts_at,ends_at) VALUES ($1,$2,'2032-04-01','2032-04-30')`,
      [interpreterId, accountId],
    );
    await second.query('BEGIN');
    secondOpen = true;
    const conflicting = second.query(
      `INSERT INTO public.interpreter_account_assignments
       (interpreter_id,account_id,starts_at,ends_at) VALUES ($1,$2,'2032-04-30','2032-05-10')`,
      [interpreterId, accountId],
    ).then(() => null, error => (error as { code?: string }).code ?? 'unknown');
    const deadline = Date.now() + 3000;
    let waiting = false;
    while (Date.now() < deadline) {
      const activity = await observer.query<{ waiting: boolean }>(`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND pid<>pg_backend_pid()
            AND wait_event_type='Lock') AS waiting
      `);
      if (activity.rows[0]?.waiting) { waiting = true; break; }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(waiting, true);
    phase = 'overlap exclusion result';
    await first.query('COMMIT');
    firstOpen = false;
    const conflictCode = await conflicting;
    assert.equal(conflictCode, '23P01');
    await second.query('ROLLBACK');
    secondOpen = false;
    const rows = await observer.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM public.interpreter_account_assignments
       WHERE interpreter_id=$1 AND account_id=$2 AND starts_at >= '2032-04-01'`,
      [interpreterId, accountId],
    );
    assert.equal(rows.rows[0]?.count, 1);
    console.log('Synthetic PostgreSQL assignment race passed: overlapping inclusive intervals serialized to one durable assignment and SQLSTATE 23P01.');
  } finally {
    if (firstOpen) await first.query('ROLLBACK').catch(() => undefined);
    if (secondOpen) await second.query('ROLLBACK').catch(() => undefined);
    await first.end().catch(() => undefined);
    await second.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    if (interpreterId !== undefined && accountId !== undefined) {
      await prisma.interpreterAccountAssignment.deleteMany({ where: { interpreterId, accountId } }).catch(() => undefined);
    }
    if (accountId !== undefined) await prisma.account.deleteMany({ where: { id: accountId } }).catch(() => undefined);
    if (interpreterId !== undefined) await prisma.interpreter.deleteMany({ where: { id: interpreterId } }).catch(() => undefined);
  }
}

void main().catch((error: unknown) => {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : 'synthetic-assertion';
  console.error(`Synthetic PostgreSQL assignment concurrency verifier failed (${code}, ${phase}).`);
  process.exitCode = 1;
});
