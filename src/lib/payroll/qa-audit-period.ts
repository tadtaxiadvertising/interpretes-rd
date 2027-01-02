/**
 * Payroll periods are PostgreSQL DATE labels; QA auditDate is a timestamp.
 * Translate each calendar boundary into an instant in the operational
 * timezone. Use an exclusive next-day boundary to include sub-millisecond
 * timestamps on the last day without overlapping the following payroll.
 */
const operationalClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Santo_Domingo',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23', timeZoneName: 'longOffset',
});

function calendarLabel(date: Date): string {
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid payroll calendar period');
  const label = date.toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(label) || label.startsWith('0000-')) {
    throw new Error('Invalid payroll calendar period');
  }
  return label;
}

function operationalMidnight(label: string): Date {
  // Resolve the offset for this specific day, not the current date or
  // the runtime timezone. Verify midnight rather than guessing if a
  // historical offset transition makes the conversion ambiguous.
  const noon = new Date(label + 'T12:00:00.000Z');
  const offset = operationalClock.formatToParts(noon).find(part => part.type === 'timeZoneName')?.value;
  const match = offset?.match(/^GMT([+-]\d{2}:\d{2})$/);
  if (!match) throw new Error('Cannot resolve payroll calendar boundary');
  const instant = new Date(label + 'T00:00:00' + match[1]);
  if (!Number.isFinite(instant.getTime())) throw new Error('Cannot resolve payroll calendar boundary');
  const parts = new Map(operationalClock.formatToParts(instant).map(part => [part.type, part.value]));
  if ([parts.get('year')?.padStart(4, '0'), parts.get('month'), parts.get('day')].join('-') !== label ||
      parts.get('hour') !== '00' || parts.get('minute') !== '00' || parts.get('second') !== '00') {
    throw new Error('Cannot resolve payroll calendar boundary');
  }
  return instant;
}

export function getPayrollQaAuditRange(periodStart: Date, periodEnd: Date): { gte: Date; lt: Date } {
  const start = calendarLabel(periodStart);
  const end = calendarLabel(periodEnd);
  if (start > end) throw new Error('Invalid payroll calendar period');
  const nextDay = new Date(end + 'T00:00:00.000Z');
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  return {
    gte: operationalMidnight(start),
    lt: operationalMidnight(calendarLabel(nextDay)),
  };
}
