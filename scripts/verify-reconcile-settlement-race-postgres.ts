import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import prisma from '../src/lib/prisma';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import { reconcileProductionMinutes } from '../src/lib/payroll/reconcile-production-minutes';

type ReconcileRaceOutcome =
  | { ok: true; value: Awaited<ReturnType<typeof reconcileProductionMinutes>> }
  | { ok: false; error: unknown };

// Attach both handlers synchronously, before releasing the competing row lock.
// Node may otherwise terminate on an expected rejection before it is awaited.
function observeReconciliation(logId: number, minutes: number): Promise<ReconcileRaceOutcome> {
  return reconcileProductionMinutes(logId, minutes).then(
    value => ({ ok: true as const, value }),
    error => ({ ok: false as const, error }),
  );
}

async function main() {
  const target = readRoleplayCreationCiTarget(process.env);
  const observer = new Client(target);
  const externalId = `ci-payroll-race-${randomUUID()}`;
  let interpreterId: number | undefined;
  let logId: number | undefined;
  let repeatLogId: number | undefined;
  let updateRaceLogId: number | undefined;
  const paymentRecordIds: string[] = [];
  const racedPayrollIds: string[] = [];
  const racedLogIds: number[] = [];
  const paymentClients: PrismaClient[] = [];
  let locked = false;
  let reconciliation: Promise<ReconcileRaceOutcome> | undefined;

  try {
    await observer.connect();
    const identity = await observer.query<{ database: string; version: string; port: number }>(
      'SELECT current_database() AS database, current_setting(\'server_version_num\') AS version, inet_server_port() AS port',
    );
    assert.equal(identity.rows[0]?.database, target.database);
    assert.match(identity.rows[0]?.version ?? '', /^(?:16|17)/);
    assert.equal(identity.rows[0]?.port, target.port);

    const interpreter = await prisma.interpreter.create({
      data: { externalId, name: 'Synthetic payroll race fixture', tariffPerMinute: 0, metodoPago: 'Bank Transfer' },
      select: { id: true },
    });
    interpreterId = interpreter.id;
    const log = await prisma.productionLog.create({
      data: {
        interpreterId,
        date: new Date('2026-12-10T00:00:00.000Z'),
        status: 'CI_SYNTHETIC',
        interpretedMinutes: 19,
        callsAttended: 3,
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
    reconciliation = observeReconciliation(logId, 47);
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

    const outcome = await reconciliation;
    if (outcome.ok) {
      assert.ok(outcome.value.kind === 'SETTLED' || outcome.value.kind === 'CONFLICT',
        'Concurrent settlement must prevent reconciliation');
    } else {
      const code = (outcome.error as { code?: unknown } | null)?.code;
      assert.equal(code, 'P2034', 'Expected Prisma serializable conflict after concurrent settlement');
    }

    const persisted = await prisma.productionLog.findUnique({
      where: { id: logId },
      select: { isSettled: true, verifiedMinutes: true, interpretedMinutes: true, callsAttended: true },
    });
    assert.deepEqual(persisted, { isSettled: true, verifiedMinutes: 7, interpretedMinutes: 19, callsAttended: 3 });

    const repeated = await prisma.productionLog.create({
      data: {
        interpreterId,
        date: new Date('2026-12-11T00:00:00.000Z'),
        status: 'CI_SYNTHETIC',
        interpretedMinutes: 31,
        callsAttended: 4,
        verifiedMinutes: 9,
      },
      select: { id: true },
    });
    repeatLogId = repeated.id;
    const firstReconcile = await reconcileProductionMinutes(repeatLogId, 23);
    const secondReconcile = await reconcileProductionMinutes(repeatLogId, 23);
    assert.equal(firstReconcile.kind, 'UPDATED');
    assert.equal(secondReconcile.kind, 'UPDATED');
    const repeatedPersisted = await prisma.productionLog.findUnique({
      where: { id: repeatLogId },
      select: { verifiedMinutes: true, interpretedMinutes: true, callsAttended: true },
    });
    assert.deepEqual(repeatedPersisted, { verifiedMinutes: 23, interpretedMinutes: 31, callsAttended: 4 });

    const updateRaceLog = await prisma.productionLog.create({
      data: {
        interpreterId,
        date: new Date('2026-12-13T00:00:00.000Z'),
        status: 'CI_SYNTHETIC',
        interpretedMinutes: 17,
        callsAttended: 5,
        verifiedMinutes: 8,
      },
      select: { id: true },
    });
    updateRaceLogId = updateRaceLog.id;
    const updateRace = await Promise.allSettled([
      reconcileProductionMinutes(updateRaceLogId, 44),
      reconcileProductionMinutes(updateRaceLogId, 55),
    ]);
    assert.equal(updateRace.every(result => result.status === 'fulfilled' ||
      ((result.reason as { code?: string } | undefined)?.code === 'P2034')), true);
    const updateRaceFinal = await prisma.productionLog.findUnique({
      where: { id: updateRaceLogId }, select: { verifiedMinutes: true, interpretedMinutes: true, callsAttended: true },
    });
    assert.ok(updateRaceFinal?.verifiedMinutes === 44 || updateRaceFinal?.verifiedMinutes === 55);
    assert.equal(updateRaceFinal?.interpretedMinutes, 17);
    assert.equal(updateRaceFinal?.callsAttended, 5);

    const paymentRecord = await prisma.payrollRecord.create({
      data: {
        interpreterId,
        periodStart: new Date('2026-12-01T00:00:00.000Z'),
        periodEnd: new Date('2026-12-15T00:00:00.000Z'),
        totalMinutes: 60,
        grossTotal: 90,
        netTotal: 90,
        status: 'Approved',
      },
      select: { id: true },
    });
    paymentRecordIds.push(paymentRecord.id);
    for (let index = 0; index < 2; index += 1) {
      paymentClients.push(new PrismaClient({ adapter: new PrismaPg({ ...target, max: 2 }) }));
    }
    let paymentReaders = 0;
    let releasePaymentReaders!: () => void;
    const paymentGate = new Promise<void>(resolve => { releasePaymentReaders = resolve; });
    const channelPayment = async (db: PrismaClient, transactionReference: string) => db.$transaction(async tx => {
      const current = await tx.payrollRecord.findUnique({
        where: { id: paymentRecord.id },
        select: { status: true, paidAt: true },
      });
      assert.deepEqual(current, { status: 'Approved', paidAt: null });
      if (++paymentReaders === 2) releasePaymentReaders();
      await paymentGate;
      const paidAt = new Date();
      const method = 'BANKTRANSFER';
      const reconciliationHash = `PAY-${paymentRecord.id.slice(0, 12)}-${method}-${transactionReference}`;
      return tx.payrollRecord.updateMany({
        where: { id: paymentRecord.id, status: current.status!, paidAt: null },
        data: {
          status: 'Paid', paidAt, paymentDate: paidAt, transactionReference, reconciliationHash,
        },
      });
    });
    const paymentRace = await Promise.all([
      channelPayment(paymentClients[0]!, 'BANK-CHAN-A'),
      channelPayment(paymentClients[1]!, 'BANK-CHAN-B'),
    ]);
    assert.deepEqual(paymentRace.map(result => result.count).sort(), [0, 1]);
    const paid = await prisma.payrollRecord.findUnique({
      where: { id: paymentRecord.id },
      select: { status: true, paidAt: true, paymentDate: true, transactionReference: true, reconciliationHash: true },
    });
    assert.equal(paid?.status, 'Paid');
    assert.ok(paid?.paidAt);
    assert.equal(paid?.paymentDate?.getTime(), paid?.paidAt?.getTime());
    assert.ok(['BANK-CHAN-A', 'BANK-CHAN-B'].includes(paid?.transactionReference ?? ''));
    assert.equal(paid?.reconciliationHash,
      `PAY-${paymentRecord.id.slice(0, 12)}-BANKTRANSFER-${paid?.transactionReference}`);
    const replayedPayment = await prisma.payrollRecord.updateMany({
      where: { id: paymentRecord.id, status: 'Approved', paidAt: null },
      data: {
        status: 'Paid',
        paidAt: new Date(),
        paymentDate: new Date(),
        transactionReference: paid?.transactionReference ?? '',
      },
    });
    assert.equal(replayedPayment.count, 0);
    const protectedPaidRow = await prisma.payrollRecord.findUnique({
      where: { id: paymentRecord.id },
      select: { status: true, paidAt: true, paymentDate: true, transactionReference: true, reconciliationHash: true },
    });
    assert.deepEqual(protectedPaidRow, paid);

    const preTimestamped = await prisma.payrollRecord.create({
      data: {
        interpreterId,
        periodStart: new Date('2027-03-01T00:00:00.000Z'),
        periodEnd: new Date('2027-03-15T00:00:00.000Z'),
        totalMinutes: 10,
        grossTotal: 10,
        netTotal: 10,
        status: 'APPROVED',
        paidAt: new Date('2026-12-01T12:00:00.000Z'),
        transactionReference: 'LEGACY-REFERENCE',
      },
      select: { id: true },
    });
    paymentRecordIds.push(preTimestamped.id);
    const protectedClaim = await prisma.payrollRecord.updateMany({
      where: { id: preTimestamped.id, status: 'APPROVED', paidAt: null },
      data: { status: 'Paid', paidAt: new Date(), paymentDate: new Date(), transactionReference: 'NEW-REFERENCE' },
    });
    assert.equal(protectedClaim.count, 0);
    const protectedLegacy = await prisma.payrollRecord.findUnique({
      where: { id: preTimestamped.id },
      select: { status: true, paidAt: true, paymentDate: true, transactionReference: true },
    });
    assert.equal(protectedLegacy?.status, 'APPROVED');
    assert.equal(protectedLegacy?.paidAt?.toISOString(), '2026-12-01T12:00:00.000Z');
    assert.equal(protectedLegacy?.paymentDate, null);
    assert.equal(protectedLegacy?.transactionReference, 'LEGACY-REFERENCE');

    for (const transition of [
      { date: '2027-01-05', start: '2027-01-01', end: '2027-01-15', status: 'Approved' },
      { date: '2027-01-20', start: '2027-01-16', end: '2027-01-31', status: 'Paid' },
    ]) {
      const racedLog: { id: number } = await prisma.productionLog.create({
        data: {
          interpreterId,
          date: new Date(`${transition.date}T00:00:00.000Z`),
          status: 'CI_SYNTHETIC',
          interpretedMinutes: 12,
          callsAttended: 2,
          verifiedMinutes: 6,
        },
        select: { id: true },
      });
      racedLogIds.push(racedLog.id);
      const racedPayroll = await prisma.payrollRecord.create({
        data: {
          interpreterId,
          periodStart: new Date(`${transition.start}T00:00:00.000Z`),
          periodEnd: new Date(`${transition.end}T00:00:00.000Z`),
          totalMinutes: 12,
          grossTotal: 0,
          netTotal: 0,
          status: 'PENDING',
        },
        select: { id: true },
      });
      racedPayrollIds.push(racedPayroll.id);
      await observer.query('BEGIN');
      locked = true;
      await observer.query('SELECT id FROM public.payroll_records WHERE id=$1 FOR UPDATE', [racedPayroll.id]);
      const concurrentReconcile: Promise<ReconcileRaceOutcome> = observeReconciliation(racedLog.id, 44);
      reconciliation = concurrentReconcile;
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
      if (transition.status === 'Approved') {
        await observer.query('UPDATE public.payroll_records SET status=$2 WHERE id=$1', [racedPayroll.id, transition.status]);
      } else {
        const paidAt = new Date();
        await observer.query(
          `UPDATE public.payroll_records SET status='Paid', paid_at=$2, payment_date=$2,
             transaction_reference='CI-REFRESH-RACE', reconciliation_hash='ci-refresh-race-${racedPayroll.id}'
           WHERE id=$1`,
          [racedPayroll.id, paidAt],
        );
      }
      await observer.query('COMMIT');
      locked = false;
      const raceOutcome: ReconcileRaceOutcome = await concurrentReconcile;
      assert.equal(raceOutcome.ok, false);
      const unchangedLog = await prisma.productionLog.findUnique({
        where: { id: racedLog.id }, select: { verifiedMinutes: true, interpretedMinutes: true, callsAttended: true },
      });
      assert.deepEqual(unchangedLog, { verifiedMinutes: 6, interpretedMinutes: 12, callsAttended: 2 });
    }
    const assertP2002 = (error: unknown) => (error as { code?: string } | null)?.code === 'P2002';
    await assert.rejects(prisma.payrollRecord.create({
      data: {
        interpreterId,
        periodStart: new Date('2026-12-01T00:00:00.000Z'),
        periodEnd: new Date('2026-12-15T00:00:00.000Z'),
        totalMinutes: 999,
        grossTotal: 999,
        netTotal: 999,
        status: 'PENDING',
      },
    }), assertP2002);
    const exactPeriodWinner = await prisma.payrollRecord.findFirst({
      where: {
        interpreterId,
        periodStart: new Date('2026-12-01T00:00:00.000Z'),
        periodEnd: new Date('2026-12-15T00:00:00.000Z'),
      },
      select: { id: true, totalMinutes: true, grossTotal: true, netTotal: true },
    });
    assert.equal(exactPeriodWinner?.id, paymentRecord.id);
    assert.equal(exactPeriodWinner?.totalMinutes, 60);
    assert.equal(Number(exactPeriodWinner?.grossTotal), 90);
    assert.equal(Number(exactPeriodWinner?.netTotal), 90);
    await assert.rejects(prisma.payrollRecord.create({
      data: {
        interpreterId,
        periodStart: new Date('2027-02-01T00:00:00.000Z'),
        periodEnd: new Date('2027-02-15T00:00:00.000Z'),
        totalMinutes: 8,
        grossTotal: 8,
        netTotal: 8,
        reconciliationHash: paid!.reconciliationHash,
      },
    }), assertP2002);
    assert.equal(await prisma.payrollRecord.findFirst({
      where: {
        interpreterId,
        periodStart: new Date('2027-02-01T00:00:00.000Z'),
        periodEnd: new Date('2027-02-15T00:00:00.000Z'),
      },
      select: { id: true },
    }), null);
    await assert.rejects(prisma.payrollRecord.create({
      data: {
        id: paymentRecord.id,
        interpreterId,
        periodStart: new Date('2027-04-01T00:00:00.000Z'),
        periodEnd: new Date('2027-04-15T00:00:00.000Z'),
        totalMinutes: 4,
        grossTotal: 4,
        netTotal: 4,
      },
    }), assertP2002);
    assert.equal(await prisma.payrollRecord.findFirst({
      where: {
        interpreterId,
        periodStart: new Date('2027-04-01T00:00:00.000Z'),
        periodEnd: new Date('2027-04-15T00:00:00.000Z'),
      },
      select: { id: true },
    }), null);

    let rollbackLogId: number | undefined;
    let rollbackPayrollId: string | undefined;
    try {
      const rollbackFixture = await prisma.productionLog.create({
        data: {
          interpreterId,
          date: new Date('2026-12-20T00:00:00.000Z'),
          status: 'CI_SYNTHETIC',
          interpretedMinutes: 14,
          callsAttended: 2,
          verifiedMinutes: 7,
        },
        select: { id: true },
      });
      rollbackLogId = rollbackFixture.id;
      const rollbackPayroll = await prisma.payrollRecord.create({
        data: {
          interpreterId,
          periodStart: new Date('2026-12-16T00:00:00.000Z'),
          periodEnd: new Date('2026-12-31T00:00:00.000Z'),
          totalMinutes: 14,
          grossTotal: 0,
          netTotal: 0,
          status: 'PENDING',
        },
        select: { id: true },
      });
      rollbackPayrollId = rollbackPayroll.id;
      const beforeRollback = await prisma.payrollRecord.findUnique({
        where: { id: rollbackPayrollId },
        select: { totalMinutes: true, grossTotal: true, netTotal: true, verifiedMinutes: true },
      });
      await observer.query(`
        CREATE OR REPLACE FUNCTION public.ci_abort_payroll_refresh() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.id = '${rollbackPayrollId}' THEN RAISE EXCEPTION 'Synthetic payroll refresh failure'; END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER ci_abort_payroll_refresh
        BEFORE UPDATE ON public.payroll_records
        FOR EACH ROW EXECUTE FUNCTION public.ci_abort_payroll_refresh()
      `);
      await assert.rejects(reconcileProductionMinutes(rollbackLogId, 55), /Synthetic payroll refresh failure/);
      const afterRollbackLog = await prisma.productionLog.findUnique({
        where: { id: rollbackLogId }, select: { verifiedMinutes: true, interpretedMinutes: true, callsAttended: true },
      });
      const afterRollbackPayroll = await prisma.payrollRecord.findUnique({
        where: { id: rollbackPayrollId },
        select: { totalMinutes: true, grossTotal: true, netTotal: true, verifiedMinutes: true },
      });
      assert.deepEqual(afterRollbackLog, { verifiedMinutes: 7, interpretedMinutes: 14, callsAttended: 2 });
      assert.deepEqual(afterRollbackPayroll, beforeRollback);
    } finally {
      await observer.query('DROP TRIGGER IF EXISTS ci_abort_payroll_refresh ON public.payroll_records').catch(() => undefined);
      await observer.query('DROP FUNCTION IF EXISTS public.ci_abort_payroll_refresh()').catch(() => undefined);
      if (rollbackLogId !== undefined) await prisma.productionLog.deleteMany({ where: { id: rollbackLogId } });
      if (rollbackPayrollId !== undefined) await prisma.payrollRecord.deleteMany({ where: { id: rollbackPayrollId } });
    }
    console.log('Synthetic PostgreSQL financial checks passed: settlement and cross-channel payment races, repeat reconciliation, aligned payment fields, and full rollback after refresh failure.');
  } finally {
    if (locked) await observer.query('ROLLBACK').catch(() => undefined);
    if (reconciliation) await reconciliation.catch(() => undefined);
    if (logId !== undefined) {
      await prisma.productionLog.deleteMany({ where: { id: logId } });
    }
    if (repeatLogId !== undefined) {
      await prisma.productionLog.deleteMany({ where: { id: repeatLogId } });
    }
    if (updateRaceLogId !== undefined) {
      await prisma.productionLog.deleteMany({ where: { id: updateRaceLogId } });
    }
    if (interpreterId !== undefined) {
      for (const id of paymentRecordIds) await prisma.payrollRecord.deleteMany({ where: { id } }).catch(() => undefined);
      for (const id of racedPayrollIds) await prisma.payrollRecord.deleteMany({ where: { id } }).catch(() => undefined);
      for (const id of racedLogIds) await prisma.productionLog.deleteMany({ where: { id } }).catch(() => undefined);
      for (const client of paymentClients) await client.$disconnect().catch(() => undefined);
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
