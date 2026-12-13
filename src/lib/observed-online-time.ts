/**
 * Conservative estimate of authenticated platform presence, not payable time.
 * Call once per interpreter with server-received heartbeat timestamps only.
 * No extrapolation after the last observation and no legacy status backfill.
 */
export const MAX_OBSERVED_HEARTBEAT_GAP_MS = 90_000;

export type ObservedOnlineTime = {
  milliseconds: number;
  evidence: 'none' | 'insufficient' | 'observed';
};

/**
 * ProductionLog.date is a calendar DATE, but presence uses real instants.
 * Santo Domingo has used UTC-04:00 continuously since 2001.
 * Limit this new telemetry to modern calendar periods.
 */
export function getOnlineMonthWindow(period: string): { start: Date; endExclusive: Date } {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period);
  if (!match || Number(match[1]) < 2001) {
    throw new RangeError('Invalid presence period');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  return {
    start: new Date(Date.UTC(year, month - 1, 1, 4)),
    endExclusive: new Date(Date.UTC(year, month, 1, 4)),
  };
}

/**
 * Count the union of intervals between successive server-received heartbeats
 * at most 90s apart. Multiple tabs belong to the same interpreter timeline,
 * so they cannot multiply elapsed time. Short gaps can still conceal a brief
 * disconnect; this is an observation-based estimate, not exact session time.
 *
 * Include observations up to 90s outside the month on either side to recover
 * clipped boundary intervals, but never use observations after asOf.
 */
export function calculateObservedOnlineTime(
  observations: readonly Date[],
  window: { start: Date; endExclusive: Date },
  asOf: Date,
): ObservedOnlineTime {
  const start = window.start.getTime();
  const end = window.endExclusive.getTime();
  const cutoff = asOf.getTime();
  if (![start, end, cutoff].every(Number.isFinite) || end <= start) {
    throw new RangeError('Invalid presence window');
  }

  const limit = Math.min(end, cutoff);
  const points = [...new Set(observations.map(value => value.getTime()))];
  if (!points.every(Number.isFinite)) {
    throw new RangeError('Invalid presence observation');
  }
  if (limit <= start) return { milliseconds: 0, evidence: 'none' };

  const ordered = points
    .filter(value => value <= cutoff &&
      value >= start - MAX_OBSERVED_HEARTBEAT_GAP_MS &&
      value <= limit + MAX_OBSERVED_HEARTBEAT_GAP_MS)
    .sort((a, b) => a - b);
  let milliseconds = 0;
  const hasPointInWindow = ordered.some(value => value >= start && value < limit);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (current - previous > MAX_OBSERVED_HEARTBEAT_GAP_MS) continue;
    milliseconds += Math.max(0, Math.min(current, limit) - Math.max(previous, start));
  }
  return {
    milliseconds,
    evidence: milliseconds > 0 ? 'observed' : hasPointInWindow ? 'insufficient' : 'none',
  };
}
