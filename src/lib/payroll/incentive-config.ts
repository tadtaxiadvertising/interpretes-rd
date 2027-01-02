/** Shared storage contract for the incentive writer and payroll reader. */
export interface IncentiveTier {
  tierNumber: number;
  minHours: number;
  bonus: number;
}

export class InvalidIncentiveConfigError extends Error {
  constructor() {
    super('Invalid incentive configuration');
    this.name = 'InvalidIncentiveConfigError';
  }
}

export function parseStoredIncentiveTiers(configs: readonly { key: string; value: string }[]): IncentiveTier[] {
  const tierMap = new Map<number, Partial<IncentiveTier>>();

  // Validate the complete stored value, including decimal/exponent forms
  // produced by String(number) in the dedicated configuration writer.
  // Bounds match IncentiveTierSchema; never silently truncate or default.
  const parseValue = (value: string, max: number): number => {
    const raw = value.trim();
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
      throw new InvalidIncentiveConfigError();
    }
    const number = Number(raw);
    if (!Number.isFinite(number) || number < 0 || number > max ||
        (number === 0 && /[1-9]/.test(raw.split(/[eE]/)[0]))) {
      throw new InvalidIncentiveConfigError();
    }
    return number;
  };

  for (const config of configs) {
    const match = config.key.match(/^tier(\d+)_(hours|bonus)$/);
    if (!match) continue;

    const tierNumber = Number(match[1]);
    if (!Number.isSafeInteger(tierNumber) || tierNumber < 1 || tierNumber > 20 ||
        String(tierNumber) !== match[1]) {
      throw new InvalidIncentiveConfigError();
    }
    const tier = tierMap.get(tierNumber) ?? { tierNumber };
    if (match[2] === 'hours') {
      if (tier.minHours !== undefined) throw new InvalidIncentiveConfigError();
      tier.minHours = parseValue(config.value, 10000);
    } else {
      if (tier.bonus !== undefined) throw new InvalidIncentiveConfigError();
      tier.bonus = parseValue(config.value, 1000000);
    }
    tierMap.set(tierNumber, tier);
  }

  const tiers: IncentiveTier[] = [];
  for (const [tierNumber, partial] of tierMap) {
    if (partial.minHours === undefined || partial.bonus === undefined) {
      // A missing pair is not an intentional zero bonus.
      throw new InvalidIncentiveConfigError();
    }
    tiers.push({ tierNumber, minHours: partial.minHours, bonus: partial.bonus });
  }

  // Preserve the highest qualifying hours rule. Equal thresholds with
  // different bonuses are ambiguous and require administrative review.
  const thresholdBonuses = new Map<number, number>();
  for (const tier of tiers) {
    const previous = thresholdBonuses.get(tier.minHours);
    if (previous !== undefined && previous !== tier.bonus) {
      throw new InvalidIncentiveConfigError();
    }
    thresholdBonuses.set(tier.minHours, tier.bonus);
  }
  tiers.sort((a, b) => b.minHours - a.minHours || a.tierNumber - b.tierNumber);

  return tiers;
}
