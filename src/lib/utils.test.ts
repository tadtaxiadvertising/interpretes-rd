import { afterEach, describe, expect, it } from 'vitest';
import { formatDate, formatTime } from './utils';

const originalTZ = process.env.TZ;

afterEach(() => {
  if (originalTZ === undefined) delete process.env.TZ;
  else process.env.TZ = originalTZ;
});

describe('formatDate', () => {
  it('uses Dominican Spanish formatting regardless of the host timezone', () => {
    const iso = '2026-11-28T16:30:00.000Z';
    const inDefaultZone = formatDate(iso);
    process.env.TZ = 'Asia/Tokyo';

    expect(formatDate(iso)).toBe(inDefaultZone);
    expect(inDefaultZone).not.toContain('Nov');
    expect(inDefaultZone).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
  });

  it('uses a stable fallback for invalid dates', () => {
    expect(formatDate('not-a-date')).toBe('—');
  });
});

describe('formatTime', () => {
  it('uses Dominican Spanish formatting regardless of the host timezone', () => {
    const iso = '2026-11-28T16:30:00.000Z';
    const inDefaultZone = formatTime(iso);
    process.env.TZ = 'Asia/Tokyo';

    expect(formatTime(iso)).toBe(inDefaultZone);
    // ICU inserts a non-breaking space before the "m." marker; normalize it.
    expect(inDefaultZone.replace(/\u00A0/g, ' ')).toBe('12:30 p. m.');
  });

  it('uses a stable fallback for invalid dates', () => {
    expect(formatTime('not-a-date')).toBe('—');
  });
});
