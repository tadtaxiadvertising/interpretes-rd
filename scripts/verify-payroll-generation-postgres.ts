import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import prisma from '../src/lib/prisma';
import { createPayrollRecord } from '../src/lib/payroll';
import { generateUnprocessedPayroll } from '../src/lib/payroll/generate-unprocessed-payroll';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';

async function main() {
  const target = readRoleplayCreationCiTarget(process.env);
  const observer = new Client(target);
  const externalIds: string[] = [];
  const interpreterIds: number[] = [];
  const logIds: number[] = [];
  const payrollIds: string[] = [];
  const triggerName = 'ci_abort_payroll_log_claim';
  const functionName = 'ci_abort_payroll_log_claim_fn';
  let triggerInstalled = false;
  try {
    await observer.connect();
    const identity = await observer.query<{ database: string; version: string; port: number }>(
      `SELECT current_database() AS database, current_setting('server_version_num') AS version,
              inet_server_port() AS port`,
    );
    assert.equal(identity.rows[0]?.database, target.database);
    assert.equal(identity.rows[0]?.port, target.port);
    assert.match(identity.rows[0]?.version ?? '', /^17/);

    const createInterpreter = async () => {
      const externalId = `ci-payroll-generation-${randomUUID()}`;
      externalIds.push(externalId);
      const result = await prisma.interpreter.create({
        data: { externalId, name: 'Synthetic payroll generation', tariffPerMinute: 1, monthlyGoal: 0 },
        select: { id: true },
      });
      interpreterIds.push(result.id);
      return result.id;
    };
    const makeLog = async (interpreterId: number, date: string, minutes: number, status = 'PENDING') => {
      const log = await prisma.productionLog.create({
        data: {
          interpreterId, date: new Date(`${date}T00:00:00.000Z`), status,
          interpretedMinutes: minutes, callsAttended: 1,
        },
        select: { id: true },
      });
      logIds.push(log.id);
      return log.id;
    };

    // Existing processed work sits between pending rows. The generated amount
    // must include only the IDs claimed by this transaction.
    const interpreterId = await createInterpreter();
    const firstId = await makeLog(interpreterId, '2026-12-02', 11);
    await makeLog(interpreterId, '2026-12-03', 700, 'PROCESSED');
    const lastId = await makeLog(interpreterId, '2026-12-04', 13);
    await prisma.productionLog.update({ where: { id: firstId }, data: { interpretedMinutes: 17 } });
    const generated = await generateUnprocessedPayroll(interpreterId);
    assert.ok(generated);
    payrollIds.push(generated.id);
    assert.equal(generated.totalMinutes, 30);
    const claimedRows = await prisma.productionLog.findMany({
      where: { id: { in: [firstId, lastId] } }, select: { id: true, status: true },
    });
    assert.equal(claimedRows.length, 2);
    assert.ok(claimedRows.every(row => row.status === 'PROCESSED'));
    assert.equal(await generateUnprocessedPayroll(interpreterId), null);

    // Two generators race on the same unprocessed period. At most one may
    // commit a payroll and claim its logs.
    const concurrentInterpreterId = await createInterpreter();
    await makeLog(concurrentInterpreterId, '2026-11-03', 25);
    const racing = await Promise.allSettled([
      generateUnprocessedPayroll(concurrentInterpreterId),
      generateUnprocessedPayroll(concurrentInterpreterId),
    ]);
    const committed = racing.filter(result => result.status === 'fulfilled' && result.value !== null);
    assert.equal(committed.length, 1);
    if (committed[0]?.status === 'fulfilled' && committed[0].value) payrollIds.push(committed[0].value.id);
    const concurrentPayrolls = await prisma.payrollRecord.count({ where: { interpreterId: concurrentInterpreterId } });
    assert.equal(concurrentPayrolls, 1);

    const explicitInterpreterId = await createInterpreter();
    await makeLog(explicitInterpreterId, '2026-08-06', 37);
    const explicitStart = new Date('2026-08-01T00:00:00.000Z');
    const explicitEnd = new Date('2026-08-15T00:00:00.000Z');
    const explicitPayroll = await createPayrollRecord(explicitInterpreterId, explicitStart, explicitEnd);
    payrollIds.push(explicitPayroll.id);
    assert.equal(explicitPayroll.totalMinutes, 37);
    await assert.rejects(createPayrollRecord(explicitInterpreterId, explicitStart, explicitEnd),
      error => (error as { code?: string }).code === 'P2002');
    assert.equal(await prisma.payrollRecord.count({ where: { interpreterId: explicitInterpreterId } }), 1);

    const actionRaceInterpreterId = await createInterpreter();
    await makeLog(actionRaceInterpreterId, '2026-07-09', 29);
    const actionRace = await Promise.allSettled([
      createPayrollRecord(actionRaceInterpreterId, new Date('2026-07-01T00:00:00.000Z'), new Date('2026-07-15T00:00:00.000Z')),
      createPayrollRecord(actionRaceInterpreterId, new Date('2026-07-01T00:00:00.000Z'), new Date('2026-07-15T00:00:00.000Z')),
    ]);
    assert.equal(actionRace.filter(result => result.status === 'fulfilled').length, 1);
    if (actionRace[0]?.status === 'fulfilled') payrollIds.push(actionRace[0].value.id);
    if (actionRace[1]?.status === 'fulfilled') payrollIds.push(actionRace[1].value.id);
    assert.equal(await prisma.payrollRecord.count({ where: { interpreterId: actionRaceInterpreterId } }), 1);

    // Force the post-create production claim to fail in PostgreSQL. The
    // payroll insert and its hash must roll back with the failed update.
    const rollbackInterpreterId = await createInterpreter();
    const rollbackLogId = await makeLog(rollbackInterpreterId, '2026-10-08', 41);
    await observer.query(`
      CREATE OR REPLACE FUNCTION public.${functionName}() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN
        IF OLD.id = ${rollbackLogId} THEN RAISE EXCEPTION 'Synthetic payroll production-claim failure'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER ${triggerName}
      BEFORE UPDATE ON public.production_logs
      FOR EACH ROW EXECUTE FUNCTION public.${functionName}()
    `);
    triggerInstalled = true;
    await assert.rejects(generateUnprocessedPayroll(rollbackInterpreterId),
      /Synthetic payroll production-claim failure/);
    assert.equal(await prisma.payrollRecord.count({ where: { interpreterId: rollbackInterpreterId } }), 0);
    const rollbackLog = await prisma.productionLog.findUnique({ where: { id: rollbackLogId }, select: { status: true } });
    assert.equal(rollbackLog?.status, 'PENDING');

    console.log('PostgreSQL 17 generation integration passed: fresh in-transaction source values, exact unprocessed log set, same-period race with one commit, and rollback after failed production claim.');
  } finally {
    if (triggerInstalled) {
      await observer.query(`DROP TRIGGER IF EXISTS ${triggerName} ON public.production_logs`).catch(() => undefined);
      await observer.query(`DROP FUNCTION IF EXISTS public.${functionName}()`).catch(() => undefined);
    }
    if (payrollIds.length) await prisma.payrollRecord.deleteMany({ where: { id: { in: payrollIds } } }).catch(() => undefined);
    if (interpreterIds.length) {
      await prisma.payrollRecord.deleteMany({ where: { interpreterId: { in: interpreterIds } } }).catch(() => undefined);
      await prisma.productionLog.deleteMany({ where: { interpreterId: { in: interpreterIds } } }).catch(() => undefined);
      await prisma.interpreter.deleteMany({ where: { id: { in: interpreterIds } } }).catch(() => undefined);
    }
    await observer.end().catch(() => undefined);
  }
}

void main().catch((error: unknown) => {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : 'synthetic-assertion';
  console.error(`Synthetic PostgreSQL payroll generation verifier failed (${code}).`);
  process.exitCode = 1;
});
