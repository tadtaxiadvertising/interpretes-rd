import {
  isDimensionScore, ROLEPLAY_DIMENSIONS, ROLEPLAY_WEIGHTS,
  ROLEPLAY_PASS_THRESHOLD, ROLEPLAY_REVIEW_THRESHOLD,
  type RoleplayScoreInput, type RoleplayScoreResult,
} from './scoring';

/** Experimental decimal contract. Never select this for historical QA by default. */
export const ROLEPLAY_DECIMAL_FORMULA_VERSION = 'roleplay-decimal-v2' as const;

/** Only accept values representable by the persisted NUMERIC(5,2) columns.
 * Comparing the round-trip value avoids silently normalizing extra precision.
 */
export function roleplayDimensionCents(value: number): number {
  if (!isDimensionScore(value)) throw new RangeError('Invalid roleplay dimension');
  const cents = Math.round(value * 100);
  if (cents / 100 !== value) throw new RangeError('Roleplay dimension requires at most two decimals');
  return cents;
}

/** Same integer arithmetic as staged roleplay_revision_total.
 * Inputs are hundredths of 0..10; output is hundredths of 0..100.
 * No binary floating-point operations participate in rounding the total.
 */
export function calculateDecimalRoleplayScore(input: RoleplayScoreInput): RoleplayScoreResult {
  const weighted = ROLEPLAY_DIMENSIONS.reduce((sum, key) =>
    sum + roleplayDimensionCents(input[key]) * Math.round(ROLEPLAY_WEIGHTS[key] * 100), 0);
  const critical = input.criticalError === true;
  const cents = critical ? 0 : Math.floor((weighted + 5) / 10);
  const passed = !critical && cents >= ROLEPLAY_PASS_THRESHOLD * 100;
  return {
    totalScore: cents / 100,
    passed,
    actionRequired: !passed ? 'Advertencia / Coaching' :
      cents < ROLEPLAY_REVIEW_THRESHOLD * 100 ? 'Feedback Requerido' : 'Ninguna',
  };
}
