/**
 * Payroll payment-day rules are configured for the operational timezone,
 * not the runtime's TZ (which may be UTC in Easypanel/CI).
 *
 * Return the same English weekday and non-padded day-of-month values used by
 * Interpreter.paymentDay for Weekly, Biweekly, and Monthly schedules.
 */
export function getSantoDomingoPaymentDay(date: Date | string): {
  dayOfWeek: string;
  dayOfMonth: string;
} {
  // YYYY-MM-DD is an explicit calendar day, not a timestamp in UTC.
  // Noon UTC is safely within the requested Santo Domingo calendar day.
  let instant: Date;
  if (typeof date === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error('Invalid payment calendar date');
    }
    instant = new Date(`${date}T12:00:00.000Z`);
    if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== date) {
      throw new Error('Invalid payment calendar date');
    }
  } else {
    instant = date;
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Santo_Domingo',
    weekday: 'long',
    day: 'numeric',
  }).formatToParts(instant);

  const dayOfWeek = parts.find((part) => part.type === 'weekday')?.value;
  const dayOfMonth = parts.find((part) => part.type === 'day')?.value;

  if (!dayOfWeek || !dayOfMonth) {
    throw new Error('Cannot determine payment day in operational timezone');
  }
  return { dayOfWeek, dayOfMonth };
}

/**
 * Preserve the legacy first-half-of-current-month default, but determine
 * the month in the operational timezone. Return UTC midnight DATE labels,
 * not local midnight instants, for Prisma DATE fields and calendar queries.
 */
export function getDefaultPayrollPeriod(now: Date): { periodStart: Date; periodEnd: Date } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Santo_Domingo',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const year = parts.find(part => part.type === 'year')?.value.padStart(4, '0');
  const month = parts.find(part => part.type === 'month')?.value;
  if (!year || !month || !/^\d{4}$/.test(year) || year === '0000' || !/^(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error('Cannot determine default payroll calendar month');
  }
  return {
    periodStart: new Date(year + '-' + month + '-01T00:00:00.000Z'),
    periodEnd: new Date(year + '-' + month + '-15T00:00:00.000Z'),
  };
}
