import { describe, expect, it } from 'vitest';
import { calculateRoleplayScore } from './scoring';
import { calculateDecimalRoleplayScore, roleplayDimensionCents, ROLEPLAY_DECIMAL_FORMULA_VERSION } from './decimal-scoring';

const uniform = (v: number) => ({protocol:v, interpretation:v, language:v, service:v, technical:v});

describe('experimental exact roleplay decimal contract', () => {
  it('uses an explicit version and preserves established thresholds', () => {
    expect(ROLEPLAY_DECIMAL_FORMULA_VERSION).toBe('roleplay-decimal-v2');
    for (const v of [0, 6.99, 7, 8.49, 8.5, 10]) {
      expect(calculateDecimalRoleplayScore(uniform(v))).toEqual(calculateRoleplayScore(uniform(v)));
    }
  });
  it.each([
    [1.01,1.16,25.67,25.68],
    [1.01,1.24,25.99,26],
    [1.01,2.75,32.03,32.04],
    [3.57,10,69.99,70],
    [3.65,9.93,69.99,70],
    [3.73,9.86,69.99,70],
  ])('documents historical rounding differences (%s, %s)', (protocol,interpretation,legacy,exact) => {
    const input={...uniform(7),protocol,interpretation};
    expect(calculateRoleplayScore(input).totalScore).toBe(legacy);
    expect(calculateDecimalRoleplayScore(input).totalScore).toBe(exact);
    expect(calculateDecimalRoleplayScore(input).passed).toBe(exact>=70);
  });
  it('applies half-up rounding and critical error semantics', () => {
    expect(calculateDecimalRoleplayScore({...uniform(0),protocol:0.01}).totalScore).toBe(0.04);
    expect(calculateDecimalRoleplayScore({...uniform(10),criticalError:true})).toEqual({
      totalScore:0,passed:false,actionRequired:'Advertencia / Coaching',
    });
  });
  it('round-trips all 1001 representable dimension values', () => {
    for(let i=0;i<=1000;i++) expect(roleplayDimensionCents(i/100)).toBe(i);
  });
  it.each([-1,10.01,NaN,Infinity,1.001,1.00000000001])('rejects invalid dimension %s', v => {
    expect(()=>calculateDecimalRoleplayScore(uniform(v))).toThrow(RangeError);
  });
});
