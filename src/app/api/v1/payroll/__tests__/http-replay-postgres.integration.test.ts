// @vitest-environment node
import { afterAll, describe, expect, it, vi } from 'vitest';
import { readRoleplayCreationCiTarget } from '../../../../../../scripts/roleplay-creation-ci-target.mjs';

const mocks = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({ guardApiAuth: vi.fn(async () => null) }));
vi.mock('@/lib/auth/actions', () => ({ validateAction: vi.fn(async () => ({ user: { role: 'admin', userId: 'synthetic-admin' } })) }));
vi.mock('@/lib/notifications/notify-payroll', () => ({ notifyPayrollMilestone: mocks.notify }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.unmock('@/lib/prisma');

import prisma from '@/lib/prisma';
import { PATCH as pay } from '../pay/route';
import { POST as generate } from '../generate/route';
import { POST as verify } from '../verify/route';
import { getSantoDomingoPaymentDay } from '@/lib/payroll/payment-schedule-date';

const allowedTarget = (() => {
  try { readRoleplayCreationCiTarget(process.env); return true; }
  catch { return false; }
})();

describe('financial HTTP replay against isolated PostgreSQL', () => {
  it.skipIf(!allowedTarget)('recovers lost HTTP replies without duplicating payroll, payment, reconciliation or milestone events', async () => {
    const tag = `http-replay-${crypto.randomUUID()}`;
    const createdInterpreterIds: number[] = [];
    const createdPayrollIds: string[] = [];
    const createdLogIds: number[] = [];
    const createInterpreter = async (extra: Record<string, unknown> = {}) => {
      const row = await prisma.interpreter.create({
        data: { externalId: tag + '-' + createdInterpreterIds.length, name: 'Synthetic HTTP replay', tariffPerMinute: 1, monthlyGoal: 0, ...extra },
        select: { id: true },
      });
      createdInterpreterIds.push(row.id);
      return row.id;
    };
    try {
      const targetDate = '2026-12-29';
      const schedule = getSantoDomingoPaymentDay(targetDate);
      const scheduledInterpreterId = await createInterpreter({
        status: 'Activo', paymentFrequency: 'Weekly', paymentDay: schedule.dayOfWeek,
      });
      const log = await prisma.productionLog.create({
        data: { interpreterId: scheduledInterpreterId, date: new Date('2026-12-28T00:00:00.000Z'), status: 'PENDING', interpretedMinutes: 32, callsAttended: 2 },
        select: { id: true },
      });
      createdLogIds.push(log.id);
      const generationRequest = () => new Request('https://synthetic.invalid/api/v1/payroll/generate', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ targetDate }),
      });
      const lostGenerationReply = await generate(generationRequest());
      expect(lostGenerationReply.status).toBe(200);
      const generationBody = await lostGenerationReply.json() as { results: Array<{ interpreterId: number; status: string }> };
      expect(generationBody.results).toContainEqual(expect.objectContaining({ interpreterId: scheduledInterpreterId, status: 'Success' }));
      const generationReplay = await generate(generationRequest());
      expect(generationReplay.status).toBe(200);
      const generated = await prisma.payrollRecord.findMany({ where: { interpreterId: scheduledInterpreterId } });
      createdPayrollIds.push(...generated.map(row => row.id));
      expect(generated).toHaveLength(1);
      expect(generated[0]?.totalMinutes).toBe(32);
      expect(await prisma.productionLog.count({ where: { id: log.id, status: 'PROCESSED' } })).toBe(1);

      const paymentInterpreterId = await createInterpreter();
      const paymentRecord = await prisma.payrollRecord.create({
        data: { interpreterId: paymentInterpreterId, periodStart: new Date('2026-11-01T00:00:00.000Z'), periodEnd: new Date('2026-11-15T00:00:00.000Z'), totalMinutes: 20, grossTotal: 20, netTotal: 20, status: 'Approved' },
        select: { id: true },
      });
      createdPayrollIds.push(paymentRecord.id);
      const paymentRequest = () => new Request('https://synthetic.invalid/api/v1/payroll/pay', {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ payrollRecordId: paymentRecord.id, transactionReference: 'SYNTH-HTTP-REPLAY-01' }),
      });
      const lostPaymentReply = await pay(paymentRequest());
      expect(lostPaymentReply.status).toBe(200);
      await lostPaymentReply.body?.cancel();
      const paymentReplay = await pay(paymentRequest());
      expect(paymentReplay.status).toBe(409);
      const paid = await prisma.payrollRecord.findUnique({ where: { id: paymentRecord.id }, select: { status: true, paidAt: true, paymentDate: true, transactionReference: true } });
      expect(paid?.status).toBe('Paid');
      expect(paid?.paidAt?.getTime()).toBe(paid?.paymentDate?.getTime());
      expect(paid?.transactionReference).toBe('SYNTH-HTTP-REPLAY-01');
      expect(mocks.notify).toHaveBeenCalledTimes(1);
      expect(mocks.notify).toHaveBeenCalledWith(paymentRecord.id, 'paid');
      mocks.notify.mockClear();

      const reconcileInterpreterId = await createInterpreter();
      const reconcileRecord = await prisma.payrollRecord.create({
        data: { interpreterId: reconcileInterpreterId, periodStart: new Date('2026-10-01T00:00:00.000Z'), periodEnd: new Date('2026-10-15T00:00:00.000Z'), totalMinutes: 20, grossTotal: 20, netTotal: 20, status: 'PENDING' },
        select: { id: true },
      });
      createdPayrollIds.push(reconcileRecord.id);
      const verifyRequest = () => new Request('https://synthetic.invalid/api/v1/payroll/verify', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ payrollRecordId: reconcileRecord.id, action: 'verify', verifiedMinutes: 44 }),
      });
      const lostVerifyReply = await verify(verifyRequest());
      expect(lostVerifyReply.status).toBe(200);
      await lostVerifyReply.body?.cancel();
      const verifyReplay = await verify(verifyRequest());
      expect(verifyReplay.status).toBe(200);
      const reconciled = await prisma.payrollRecord.findUnique({ where: { id: reconcileRecord.id }, select: { status: true, verifiedMinutes: true, totalMinutes: true, grossTotal: true, netTotal: true } });
      expect(reconciled).toMatchObject({ status: 'APPROVED', verifiedMinutes: 44, totalMinutes: 20 });
      expect(Number(reconciled?.grossTotal)).toBe(44);
      expect(Number(reconciled?.netTotal)).toBe(44);
      expect(mocks.notify).toHaveBeenCalledTimes(2);
      expect(mocks.notify).toHaveBeenNthCalledWith(1, reconcileRecord.id, 'approved');
      expect(mocks.notify).toHaveBeenNthCalledWith(2, reconcileRecord.id, 'approved');
    } finally {
      if (createdPayrollIds.length) await prisma.payrollRecord.deleteMany({ where: { id: { in: createdPayrollIds } } });
      if (createdLogIds.length) await prisma.productionLog.deleteMany({ where: { id: { in: createdLogIds } } });
      if (createdInterpreterIds.length) await prisma.interpreter.deleteMany({ where: { id: { in: createdInterpreterIds } } });
      mocks.notify.mockClear();
    }
  }, 120_000);
});

afterAll(async () => { if (allowedTarget) await prisma.$disconnect(); });
