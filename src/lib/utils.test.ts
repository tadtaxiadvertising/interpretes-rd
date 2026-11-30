import { afterEach, describe, expect, it } from 'vitest';
import { formatDate } from './utils';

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
