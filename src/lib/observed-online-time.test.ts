import { describe, expect, it } from 'vitest';
import { calculateObservedOnlineTime, getOnlineMonthWindow } from './observed-online-time';

const window = getOnlineMonthWindow('2026-12');
const asOf = new Date('2027-01-02T00:00:00Z');
const times = (...seconds: number[]) =>
  seconds.map(second => new Date(window.start.getTime() + second * 1000));

describe('observed monthly platform presence', () => {
  it('uses Dominican midnight, not UTC calendar midnight, including December rollover', () => {
    expect(window.start.toISOString()).toBe('2026-12-01T04:00:00.000Z');
    expect(window.endExclusive.toISOString()).toBe('2027-01-01T04:00:00.000Z');
    expect(getOnlineMonthWindow('2028-02').endExclusive.toISOString()).toBe('2028-03-01T04:00:00.000Z');
  });

  it.each(['2026-00', '2026-13', '1999-01', 'invalid'])('rejects invalid modern periods: %s', period => {
    expect(() => getOnlineMonthWindow(period)).toThrow(RangeError);
  });

  it('does not invent history or turn one heartbeat into a connected session', () => {
    expect(calculateObservedOnlineTime([], window, asOf)).toEqual({ milliseconds: 0, evidence: 'none' });
    expect(calculateObservedOnlineTime(times(60), window, asOf)).toEqual({ milliseconds: 0, evidence: 'insufficient' });
  });

  it('deduplicates observations across tabs and ignores input order', () => {
    const points = times(90, 0, 15, 60, 15, 30, 60, 90);
    expect(calculateObservedOnlineTime(points, window, asOf)).toEqual({ milliseconds: 90_000, evidence: 'observed' });
    expect(points[0].getTime()).toBe(window.start.getTime() + 90_000);
  });

  it('does not fill long disconnections or extrapolate after the final ping', () => {
    expect(calculateObservedOnlineTime(times(0, 90, 181, 241), window, asOf))
      .toEqual({ milliseconds: 150_000, evidence: 'observed' });
  });

  it('accepts the 90 second boundary but excludes a gap one millisecond larger', () => {
    const first = times(0)[0];
    expect(calculateObservedOnlineTime([first, new Date(first.getTime() + 90_000)], window, asOf).milliseconds).toBe(90_000);
    expect(calculateObservedOnlineTime([first, new Date(first.getTime() + 90_001)], window, asOf).milliseconds).toBe(0);
  });

  it('clips the opening and closing boundary without duplicating time across months', () => {
    const points = [
      ...times(-30, 30),
      new Date(window.endExclusive.getTime() - 30_000),
      new Date(window.endExclusive.getTime() + 30_000),
    ];
    expect(calculateObservedOnlineTime(points, window, asOf).milliseconds).toBe(60_000);
    expect(calculateObservedOnlineTime(points, getOnlineMonthWindow('2026-11'), asOf).milliseconds).toBe(30_000);
    expect(calculateObservedOnlineTime(points, getOnlineMonthWindow('2027-01'), asOf).milliseconds).toBe(30_000);
  });

  it('ignores future observations and never assumes the remaining time before asOf', () => {
    expect(calculateObservedOnlineTime(times(0, 60, 120), window, times(90)[0]))
      .toEqual({ milliseconds: 60_000, evidence: 'observed' });
    expect(calculateObservedOnlineTime(times(0, 60), window, times(-1)[0]).evidence).toBe('none');
  });

  it('rejects corrupt input instead of reporting a misleading zero', () => {
    expect(() => calculateObservedOnlineTime([new Date(NaN)], window, asOf)).toThrow(RangeError);
    expect(() => calculateObservedOnlineTime([], { start: window.start, endExclusive: window.start }, asOf)).toThrow(RangeError);
    expect(() => calculateObservedOnlineTime([], window, new Date(NaN))).toThrow(RangeError);
  });
});
