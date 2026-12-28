import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import prisma from '../src/lib/prisma';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import { reconcileProductionMinutes } from '../src/lib/payroll/reconcile-production-minutes';

async function main() {
  const target = readRoleplayCreationCiTarget(process.env);
  const observer = new Client(target);
  const externalId = `ci-payroll-race-${randomUUID()}`;
  let interpreterId: number | undefined;
  let logId: number | undefined;
  let locked = false;
  let reconciliation: Promise<unknown> | undefined;

  try {
    await observer.connect();
    const identity = await observer.query<{ database: string; version: string; port: number }>(
      'SELECT current_database() AS database, current_setting(\'server_version_num\') AS version, inet_server_port() AS port',
    );
    assert.equal(identity.rows[0]?.database, target.database);
    assert.match(identity.rows[0]?.version ?? '', /^16/);
    // A Docker loopback port mapping changes the client-side port. PostgreSQL
    // still listens on its private in-container port 5432.
    assert.equal(identity.rows[0]?.port, 5432);

    const interpreter = await prisma.interpreter.create({
      data: { externalId, name: 'Synthetic payroll race fixture', tariffPerMinute: 0 },
      select: { id: true },
    });
    interpreterId = interpreter.id;
    const log = await prisma.productionLog.create({
      data: {
        interpreterId,
        date: new Date('2026-12-10T00:00:00.000Z'),
        status: 'CI_SYNTHETIC',
        verifiedMinutes: 7,
      },
      select: { id: true },
    });
    logId = log.id;

    await observer.query('BEGIN');
    locked = true;
    await observer.query('SELECT id FROM public.production_logs WHERE id = $1 FOR UPDATE', [logId]);

    // The reconciliation's serializable snapshot reads the pending row, then
    // blocks at its conditional update behind this test-owned row lock.
    reconciliation = reconcileProductionMinutes(logId, 47);
    const deadline = Date.now() + 3_000;
    let waiting = false;
    while (Date.now() < deadline) {
      const activity = await observer.query<{ waiting: boolean }>(`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
        ) AS waiting
      `);
      if (activity.rows[0]?.waiting) {
        waiting = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(waiting, true, 'Reconciliation did not reach the blocked production update');

    await observer.query(
      'UPDATE public.production_logs SET is_settled = true WHERE id = $1', [logId],
    );
    await observer.query('COMMIT');
    locked = false;

    let outcome: unknown;
    try {
      outcome = await reconciliation;
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      assert.equal(code, 'P2034', 'Expected Prisma serializable conflict after concurrent settlement');
    }
    assert.notDeepEqual(outcome, { kind: 'UPDATED' });

    const persisted = await prisma.productionLog.findUnique({
      where: { id: logId },
      select: { isSettled: true, verifiedMinutes: true },
    });
    assert.deepEqual(persisted, { isSettled: true, verifiedMinutes: 7 });
    console.log('Synthetic PostgreSQL settlement race passed: settled row remained immutable and reconciliation did not commit stale minutes.');
  } finally {
    if (locked) await observer.query('ROLLBACK').catch(() => undefined);
    if (reconciliation) await reconciliation.catch(() => undefined);
    if (logId !== undefined) {
      await prisma.productionLog.deleteMany({ where: { id: logId } });
    }
    if (interpreterId !== undefined) {
      await prisma.interpreter.deleteMany({ where: { id: interpreterId } });
    }
    await observer.end().catch(() => undefined);
  }
}

void main().catch((error) => {
  const message = error instanceof Error ? error.message.replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted database URL]') : 'Unknown failure.';
  console.error('Synthetic PostgreSQL settlement race verifier failed:', message);
  process.exitCode = 1;
});
