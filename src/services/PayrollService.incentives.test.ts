// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({ default: {} }));

import { calculateIncentive, getIncentiveTiers } from './PayrollService';

const pair = (tier: number, hours: string, bonus: string) => [
  { key: 'tier' + tier + '_hours', value: hours },
  { key: 'tier' + tier + '_bonus', value: bonus },
];
const fixture = (rows: { key: string; value: string }[]) => ({
  systemConfig: { findMany: vi.fn().mockResolvedValue(rows) },
});

describe('stored incentive configuration integrity', () => {
  it('preserves intentional empty configuration and ignores unrelated settings', async () => {
    const tx = fixture([{ key: 'tier_display_name', value: 'Synthetic' }]);
    expect(await calculateIncentive(100, tx as never)).toEqual({ totalIncentive: 0, matchedTier: null });
  });

  it('preserves fractional thresholds and uses the actual sparse tier identifier', async () => {
    const tx = fixture([...pair(8, '100.5', '50.25'), ...pair(3, '80', '25')]);
    expect(await calculateIncentive(100.49, tx as never)).toEqual({ totalIncentive: 25, matchedTier: 'tier3' });
    expect(await calculateIncentive(100.5, tx as never)).toEqual({ totalIncentive: 50.25, matchedTier: 'tier8' });
    expect(await calculateIncentive(79, tx as never)).toEqual({ totalIncentive: 0, matchedTier: null });
  });

  it('accepts zero and valid exponent notation emitted by the numeric writer', async () => {
    const tx = fixture([...pair(1, '0', '0'), ...pair(2, '1e-7', '0.125')]);
    expect(await calculateIncentive(0, tx as never)).toEqual({ totalIncentive: 0, matchedTier: 'tier1' });
    expect(await calculateIncentive(0.0000001, tx as never)).toEqual({ totalIncentive: 0.125, matchedTier: 'tier2' });
  });

  it.each(['12hours', '1,000', '', ' ', '0x10', 'NaN', 'Infinity', '-1', '10001', '1e999', '1e-999'])(
    'rejects an invalid stored hours value %j instead of calculating a bonus', async (hours) => {
      await expect(calculateIncentive(150, fixture(pair(1, hours, '50')) as never))
        .rejects.toThrow('Invalid incentive configuration');
    },
  );

  it.each(['50USD', 'NaN', '-1', '1000001', 'Infinity', ''])(
    'rejects an invalid stored bonus value %j', async (bonus) => {
      await expect(getIncentiveTiers(fixture(pair(1, '100', bonus)) as never))
        .rejects.toThrow('Invalid incentive configuration');
    },
  );

  it.each(['tier1_hours', 'tier1_bonus'])('rejects incomplete configuration %s', async (key) => {
    await expect(calculateIncentive(200, fixture([{ key, value: '100' }]) as never))
      .rejects.toThrow('Invalid incentive configuration');
  });

  it.each(['tier01_hours', 'tier0_hours', 'tier21_bonus', 'tier999999999999999999999_hours'])(
    'rejects noncanonical tier key %s', async (key) => {
      await expect(getIncentiveTiers(fixture([...pair(1, '100', '50'), { key, value: '100' }]) as never))
        .rejects.toThrow('Invalid incentive configuration');
    },
  );

  it('rejects duplicate fields without choosing the last value', async () => {
    await expect(getIncentiveTiers(fixture([...pair(1, '100', '50'), { key: 'tier1_hours', value: '120' }]) as never))
      .rejects.toThrow('Invalid incentive configuration');
  });

  it('rejects identical thresholds with different bonus amounts', async () => {
    await expect(calculateIncentive(150, fixture([...pair(1, '100', '50'), ...pair(2, '100', '75')]) as never))
      .rejects.toThrow('Invalid incentive configuration');
  });

  it('uses stable actual tier identity when equal thresholds pay the same amount', async () => {
    const tx = fixture([...pair(5, '100', '50'), ...pair(2, '100', '50')]);
    expect(await calculateIncentive(100, tx as never)).toEqual({ totalIncentive: 50, matchedTier: 'tier2' });
  });

  it.each([NaN, Infinity, -1])('rejects invalid calculated hours %s before reading settings', async (hours) => {
    const tx = fixture([]);
    await expect(calculateIncentive(hours, tx as never)).rejects.toThrow('Invalid incentive hours');
    expect(tx.systemConfig.findMany).not.toHaveBeenCalled();
  });
});
