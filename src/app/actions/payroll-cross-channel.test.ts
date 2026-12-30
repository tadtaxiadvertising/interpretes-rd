// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  transaction: vi.fn(),
  validateAction: vi.fn(),
  guardApiAuth: vi.fn(),
  notify: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({ default: {
  payrollRecord: { findUnique: mocks.findUnique, updateMany: mocks.updateMany },
  $transaction: mocks.transaction,
} }));
vi.mock('@/lib/auth/actions', () => ({ validateAction: mocks.validateAction }));
vi.mock('@/lib/api-auth', () => ({ guardApiAuth: mocks.guardApiAuth }));
vi.mock('@/lib/notifications/notify-payroll', () => ({ notifyPayrollMilestone: mocks.notify }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/security/private-admin-response', () => ({
  privateAdminJson: (body: unknown, init?: ResponseInit) => Response.json(body, init),
  privateAdminResponse: (response: Response) => response,
}));

import { markPayrollAsPaid } from './payroll.actions';
import { PATCH as payRoute } from '../api/v1/payroll/pay/route';

function formData() {
  const data = new FormData();
  data.set('id', 'cross-channel-payroll');
  data.set('transactionReference', 'BANK-CROSS-01');
  return data;
}

function apiRequest() {
  return new Request('https://interpretes.example/api/v1/payroll/pay', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payrollRecordId: 'cross-channel-payroll', transactionReference: 'BANK-CROSS-02' }),
  });
}

describe('payroll payment across Server Action and API', () => {
  it('allows one conditional winner and emits one post-write notification', async () => {
    vi.clearAllMocks();
    mocks.validateAction.mockResolvedValue({ user: { role: 'admin', userId: 'synthetic-admin' } });
    mocks.guardApiAuth.mockResolvedValue(null);
    mocks.findUnique.mockResolvedValue({
      id: 'cross-channel-payroll', status: 'Approved', paidAt: null,
      interpreter: { metodoPago: 'Bank Transfer' },
    });
    mocks.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    mocks.transaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work({
      payrollRecord: { findUnique: mocks.findUnique, updateMany: mocks.updateMany },
    }));

    const [action, response] = await Promise.all([
      markPayrollAsPaid(undefined, formData()),
      payRoute(apiRequest()),
    ]);
    const apiBody = await response.json();
    expect(Number(action.success) + Number(response.status === 200)).toBe(1);
    if (response.status !== 200) expect(apiBody).toMatchObject({ error: expect.any(String) });
    expect(mocks.updateMany).toHaveBeenCalledTimes(2);
    for (const [write] of mocks.updateMany.mock.calls) {
      expect(write.where).toMatchObject({ id: 'cross-channel-payroll', status: 'Approved', paidAt: null });
    }
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith('cross-channel-payroll', 'paid');
  });
});
