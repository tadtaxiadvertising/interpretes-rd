import prisma from '@/lib/prisma';
import { PayrollPaySchema } from '@/lib/api-schemas';
import { apiError, parseJsonBody } from '@/lib/api-responses';
import { guardApiAuth } from '@/lib/api-auth';
import { privateAdminJson, privateAdminResponse } from '@/lib/security/private-admin-response';
import { notifyPayrollMilestone } from '@/lib/notifications/notify-payroll';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import { isApprovedPayrollStatus, isPaidPayrollStatus } from '@/lib/payroll-validation';

export async function PATCH(request: Request) {
  try {
    const denied = await guardApiAuth(request, 'admin');
    if (denied) return privateAdminResponse(denied);

    const { payrollRecordId, transactionReference } = await parseJsonBody(request, PayrollPaySchema);

    // Check if payroll record exists and is in APPROVED state
    const payroll = await prisma.payrollRecord.findUnique({
      where: { id: payrollRecordId },
      select: { id: true, status: true, paidAt: true, interpreter: { select: { metodoPago: true } } },
    });

    if (!payroll) {
      return privateAdminJson({ success: false, error: 'Payroll record not found' }, { status: 404 });
    }

    if (isPaidPayrollStatus(payroll.status) || payroll.paidAt) {
      return privateAdminJson({ error: 'Payroll record has already been paid.' }, { status: 409 });
    }

    if (!isApprovedPayrollStatus(payroll.status)) {
      return privateAdminJson(
        { error: 'Payroll record must be approved before payment.' },
        { status: 403 }
      );
    }

    // Atomic claim to avoid races/double payment.
    const paidAt = new Date();
    const method = (payroll.interpreter?.metodoPago || 'Unknown')
      .replace(/[^a-zA-Z0-9]/g, '').slice(0, 12).toUpperCase() || 'UNKNOWN';
    const reconciliationHash = `PAY-${payrollRecordId.slice(0, 12)}-${method}-${transactionReference}`;
    const claim = await prisma.payrollRecord.updateMany({
      where: { id: payrollRecordId, status: payroll.status, paidAt: null },
      data: {
        status: 'Paid',
        transactionReference,
        paidAt,
        paymentDate: paidAt,
        reconciliationHash,
      }
    });

    if (claim.count === 0) {
      return privateAdminJson(
        { error: 'Concurrent modification detected; payroll record is no longer APPROVED.' },
        { status: 409 }
      );
    }

    await notifyPayrollMilestone(payrollRecordId, 'paid');
    const updatedPayroll = await prisma.payrollRecord.findUnique({
      where: { id: payrollRecordId },
    });

    return privateAdminJson({ success: true, data: updatedPayroll });
  } catch (error) {
    console.error('Payroll payment request failed:', safeServerErrorCategory(error));
    return privateAdminResponse(apiError({ error, fallback: 'Internal Server Error', exposeMessage: false }));
  }
}
