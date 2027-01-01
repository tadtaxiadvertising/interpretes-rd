import prisma from '@/lib/prisma';
import { generateUnprocessedPayroll } from '@/lib/payroll/generate-unprocessed-payroll';
import { PayrollGenerateSchema } from '@/lib/api-schemas';
import { apiError, parseJsonBody } from '@/lib/api-responses';
import { guardApiAuth } from '@/lib/api-auth';
import { privateAdminJson, privateAdminResponse } from '@/lib/security/private-admin-response';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import { getSantoDomingoPaymentDay } from '@/lib/payroll/payment-schedule-date';

export async function POST(request: Request) {
  try {
    const denied = await guardApiAuth(request, 'admin');
    if (denied) return privateAdminResponse(denied);

    const { targetDate } = await parseJsonBody(request, PayrollGenerateSchema);
    const dateToProcess = targetDate ?? new Date();
    
    // Payment schedules are stored in Santo Domingo local dates. Using the
    // server timezone (typically UTC in containers) can pay the wrong day.
    const { dayOfMonth, dayOfWeek } = getSantoDomingoPaymentDay(dateToProcess);

    // A weekday alone cannot distinguish alternate-week pay cycles. The
    // interpreter model has no biweekly anchor date; treating these accounts as
    // Weekly could prematurely create payroll and mark production as processed.
    // Fail before ANY financial writes, even if weekly/monthly accounts are
    // also due. An explicit calendar/anchor workflow must resolve the cycle.
    const unanchoredBiweekly = await prisma.interpreter.findFirst({
      where: {
        status: 'Activo',
        paymentFrequency: 'Biweekly',
        paymentDay: dayOfWeek,
      },
      select: { id: true },
    });
    if (unanchoredBiweekly) {
      return privateAdminJson({
        success: false,
        code: 'BIWEEKLY_SCHEDULE_UNCONFIGURED',
        error: 'Hay intérpretes con pago cada dos semanas, pero falta una fecha de referencia del ciclo. No se generó ninguna nómina; configura y verifica el calendario antes de reintentar.',
      }, { status: 409 });
    }

    // Only deterministic frequencies may be generated in this legacy API.
    const interpreters = await prisma.interpreter.findMany({
      where: {
        status: 'Activo',
        OR: [
          { paymentFrequency: 'Monthly', paymentDay: dayOfMonth },
          { paymentFrequency: 'Weekly', paymentDay: dayOfWeek },
        ],
      },
    });

    if (interpreters.length === 0) {
      return privateAdminJson({ message: 'No interpreters scheduled for payment today', count: 0 });
    }

    const results = [];

    // Process each interpreter atomically
    for (const interpreter of interpreters) {
      try {
        const result = await generateUnprocessedPayroll(interpreter.id);
        if (!result) continue;
        results.push({ interpreterId: interpreter.id, payrollId: result.id, status: 'Success' });
      } catch (err) {
        // The per-interpreter response is public to the authenticated caller:
        // never put Prisma/DB provider messages into the returned results.
        console.error('Payroll generation failed for one interpreter:', safeServerErrorCategory(err));
        results.push({ interpreterId: interpreter.id, error: 'No se pudo procesar este registro de nómina.', status: 'Failed' });
      }
    }

    return privateAdminJson({ success: true, results });

  } catch (error) {
    console.error('Payroll generation request failed:', safeServerErrorCategory(error));
    return privateAdminResponse(apiError({ error, fallback: 'Internal Server Error', exposeMessage: false }));
  }
}
