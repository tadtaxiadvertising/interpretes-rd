// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const generation = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  default: {
    interpreter: { findFirst: vi.fn(), findMany: vi.fn() },
    productionLog: { findMany: vi.fn() },
    payrollRecord: { findUnique: vi.fn(), updateMany: vi.fn() },
    systemConfig: { findMany: vi.fn(), upsert: vi.fn() },
    $transaction: vi.fn(),
  },
}));
vi.mock('@/lib/api-auth', () => ({ guardApiAuth: vi.fn() }));
vi.mock('@/services/PayrollService', () => ({
  calculateFullPayroll: vi.fn(),
  recalculateWithVerifiedMinutes: vi.fn(),
}));
vi.mock('@/lib/payroll/generate-unprocessed-payroll', () => ({
  generateUnprocessedPayroll: generation.run,
}));

const notices = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('@/lib/notifications/notify-payroll', () => ({ notifyPayrollMilestone: notices.notify }));

import prisma from '@/lib/prisma';
import { guardApiAuth } from '@/lib/api-auth';
import { POST as generatePayroll } from '../generate/route';
import { PATCH as payPayroll } from '../pay/route';
import { POST as verifyPayroll } from '../verify/route';
import { GET as getIncentives, POST as setIncentives } from '../../../config/incentives/route';

const request = (path: string, method: 'GET' | 'POST' | 'PATCH', body?: unknown) =>
  new Request('https://interpretes.example' + path, {
    method,
    ...(method === 'GET' ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }),
  });
const generate = () => generatePayroll(request('/api/v1/payroll/generate', 'POST'));
const pay = () => payPayroll(request('/api/v1/payroll/pay', 'PATCH', {
  payrollRecordId: 'pay-1', transactionReference: 'BANK-123',
}));
const payWithReference = (transactionReference: string) => payPayroll(request('/api/v1/payroll/pay', 'PATCH', {
  payrollRecordId: 'pay-1', transactionReference,
}));
const verify = () => verifyPayroll(request('/api/v1/payroll/verify', 'POST', {
  payrollRecordId: 'pay-1', action: 'markPaid',
}));
const incentivesGet = () => getIncentives(request('/api/config/incentives', 'GET'));
const incentivesPost = () => setIncentives(request('/api/config/incentives', 'POST', {
  tiers: [{ tierNumber: 1, hours: 100, bonus: 50 }],
}));

function assertPrivate(response: Response) {
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  for (const name of ['Authorization', 'Cookie', 'Origin']) {
    expect(response.headers.get('Vary')).toContain(name);
  }
}

function privateProviderError() {
  const error = new Error('postgresql://admin:PRIVATE_DB_PASSWORD@internal.invalid/payroll');
  error.name = 'Bearer PRIVATE_TOKEN';
  return error;
}

const secrets = /PRIVATE_DB_PASSWORD|PRIVATE_TOKEN|internal\.invalid|postgresql:\/\//;

describe('financial administrative API private error boundaries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    generation.run.mockResolvedValue(null);
    vi.mocked(guardApiAuth).mockResolvedValue(null);
    // Newly added pay-cycle preflight must be cleared to reach existing cases.
    vi.mocked(prisma.interpreter.findFirst).mockResolvedValue(null);
  });

  it.each([
    ['payroll generation', generate],
    ['payroll payment', pay],
    ['payroll verification', verify],
    ['incentive read', incentivesGet],
    ['incentive update', incentivesPost],
  ])('blocks unauthenticated %s before querying financial data', async (_name, run) => {
    vi.mocked(guardApiAuth).mockResolvedValueOnce(
      Response.json({ error: 'Forbidden' }, { status: 403 }) as never,
    );
    const response = await run();
    expect(response.status).toBe(403);
    assertPrivate(response);
    expect(prisma.interpreter.findMany).not.toHaveBeenCalled();
    expect(prisma.payrollRecord.findUnique).not.toHaveBeenCalled();
    expect(prisma.systemConfig.findMany).not.toHaveBeenCalled();
    expect(prisma.systemConfig.upsert).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['generation', generate, () => vi.mocked(prisma.interpreter.findMany).mockRejectedValueOnce(privateProviderError()), 'Internal Server Error'],
    ['payment', pay, () => vi.mocked(prisma.payrollRecord.findUnique).mockRejectedValueOnce(privateProviderError()), 'Internal Server Error'],
    ['verification', verify, () => vi.mocked(prisma.payrollRecord.findUnique).mockRejectedValueOnce(privateProviderError()), 'Internal server error'],
    ['incentives read', incentivesGet, () => vi.mocked(prisma.systemConfig.findMany).mockRejectedValueOnce(privateProviderError()), 'Failed to fetch incentive config'],
    ['incentives update', incentivesPost, () => {
      // The route now uses an interactive transaction. Exercise the actual
      // callback and inject the provider failure at its transactional upsert.
      vi.mocked(prisma.$transaction).mockImplementationOnce(async (callback: unknown) => {
        if (typeof callback !== 'function') throw new Error('Expected interactive transaction');
        return callback({ systemConfig: prisma.systemConfig, $executeRaw: vi.fn().mockResolvedValue(0) });
      });
      vi.mocked(prisma.systemConfig.upsert).mockRejectedValueOnce(privateProviderError());
    }, 'Failed to save incentive config'],
    ['incentives transaction', incentivesPost, () => vi.mocked(prisma.$transaction).mockRejectedValueOnce(privateProviderError()), 'Failed to save incentive config'],
  ])('redacts provider exceptions on %s', async (_name, run, fail, fallback) => {
    fail();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await run();
      expect(response.status).toBe(500);
      assertPrivate(response);
      expect(await response.json()).toEqual({ success: false, error: fallback });
      expect(JSON.stringify(log.mock.calls)).not.toMatch(secrets);
      expect(log).toHaveBeenCalledWith(expect.any(String), 'Error');
      if (_name === 'incentives update') {
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.systemConfig.upsert).toHaveBeenCalledTimes(1);
      }
      if (_name === 'incentives transaction') {
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.systemConfig.upsert).not.toHaveBeenCalled();
      }
    } finally { log.mockRestore(); }
  });

  it('does not expose per-interpreter transaction errors from batch payroll generation', async () => {
    vi.mocked(prisma.interpreter.findMany).mockResolvedValueOnce([{ id: 7 }] as never);
    generation.run.mockRejectedValueOnce(privateProviderError());
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await generate();
      expect(response.status).toBe(200);
      assertPrivate(response);
      expect(await response.json()).toEqual({
        success: true,
        results: [{ interpreterId: 7, error: 'No se pudo procesar este registro de nómina.', status: 'Failed' }],
      });
      expect(JSON.stringify(log.mock.calls)).not.toMatch(secrets);
      expect(log).toHaveBeenCalledWith('Payroll generation failed for one interpreter:', 'Error');
    } finally { log.mockRestore(); }
  });

  it('keeps successful incentive configuration private', async () => {
    vi.mocked(prisma.systemConfig.findMany).mockResolvedValueOnce([] as never);
    const response = await incentivesGet();
    expect(response.status).toBe(200);
    assertPrivate(response);
    expect((await response.json()).success).toBe(true);
  });
  it('publishes the same payment milestone after successful conditional writes across both API routes', async () => {
    vi.mocked(prisma.payrollRecord.findUnique).mockResolvedValue({ id: 'pay-1', status: 'APPROVED', paidAt: null } as never);
    vi.mocked(prisma.payrollRecord.updateMany).mockResolvedValue({ count: 1 });
    expect((await pay()).status).toBe(200);
    expect((await verify()).status).toBe(200);
    expect(notices.notify.mock.calls).toEqual([['pay-1', 'paid'], ['pay-1', 'paid']]);
  });

  it('does not emit a payment notice if a concurrent modification prevents the write', async () => {
    vi.mocked(prisma.payrollRecord.findUnique).mockResolvedValue({ id: 'pay-1', status: 'APPROVED', paidAt: null } as never);
    vi.mocked(prisma.payrollRecord.updateMany).mockResolvedValue({ count: 0 });
    expect((await pay()).status).toBe(409);
    expect((await verify()).status).toBe(409);
    expect(notices.notify).not.toHaveBeenCalled();
  });

  it('does not pay an already timestamped record even when its historical status is APPROVED', async () => {
    vi.mocked(prisma.payrollRecord.findUnique).mockResolvedValue({
      id: 'pay-1', status: 'APPROVED', paidAt: new Date('2026-01-02T03:04:05.000Z'),
    } as never);
    const response = await pay();
    expect(response.status).toBe(409);
    expect(prisma.payrollRecord.updateMany).not.toHaveBeenCalled();
    expect(notices.notify).not.toHaveBeenCalled();
  });

  it('uses one payment timestamp for paymentDate and paidAt and guards both status and paidAt', async () => {
    vi.mocked(prisma.payrollRecord.findUnique).mockResolvedValue({
      id: 'pay-1', status: 'Approved', paidAt: null,
      interpreter: { metodoPago: 'Bank Transfer' },
    } as never);
    vi.mocked(prisma.payrollRecord.updateMany).mockResolvedValue({ count: 1 });
    const response = await pay();
    expect(response.status).toBe(200);
    const write = vi.mocked(prisma.payrollRecord.updateMany).mock.calls[0]?.[0];
    expect(write?.where).toMatchObject({ id: 'pay-1', status: 'Approved', paidAt: null });
    expect(write?.data.paymentDate).toEqual(write?.data.paidAt);
    expect(write?.data.transactionReference).toBe('BANK-123');
  });

  it.each(['ABC', '/BAD-REF', 'BAD REF', 'A'.repeat(101)])(
    'rejects payment references that the Server Action rejects (%s)', async reference => {
      expect((await payWithReference(reference)).status).toBe(400);
      expect(prisma.payrollRecord.findUnique).not.toHaveBeenCalled();
      expect(prisma.payrollRecord.updateMany).not.toHaveBeenCalled();
    },
  );
});
