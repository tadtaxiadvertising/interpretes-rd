import { describe, expect, it } from 'vitest';
import { planGaplessPair } from './gapless-pair-preview';

const a = { start: 10, end: 20, speakerRole: 'doctor', language: 'en' };
const b = { start: 35, end: 45, speakerRole: 'doctor', language: 'en' };

describe('gapless pair audition planner (non-destructive)', () => {
  it('returns two original intervals and reports only the skipped gap', () => {
    expect(planGaplessPair(a, b, 120)).toEqual({
      first: { start: 10, end: 20 },
      second: { start: 35, end: 45 },
      skippedSeconds: 15,
      selectedSeconds: 20,
    });
  });
  it('rejects pauses handled by ordinary merge, overlaps and incompatible speakers', () => {
    expect(planGaplessPair(a, { ...b, start: 21 }, 120)).toBeNull();
    expect(planGaplessPair(a, { ...b, start: 19 }, 120)).toBeNull();
    expect(planGaplessPair(a, { ...b, speakerRole: 'patient' }, 120)).toBeNull();
    expect(planGaplessPair(a, { ...b, language: 'es' }, 120)).toBeNull();
    expect(planGaplessPair({ ...a, speakerRole: 'interpreter' },
      { ...b, speakerRole: 'interpreter' }, 120)).toBeNull();
  });
  it('agrees with editorial millisecond boundaries for short clips and exact two-second gaps', () => {
    expect(planGaplessPair({...a,start:1.1,end:1.2},{...b,start:4.1,end:4.2},10)).not.toBeNull();
    expect(planGaplessPair({...a,start:1.1,end:1.199},{...b,start:4.1,end:4.2},10)).toBeNull();
    expect(planGaplessPair({...a,start:1,end:1.2},{...b,start:3.2,end:4.2},10)).toBeNull();
    expect(planGaplessPair({...a,start:1,end:1.2},{...b,start:3.201,end:4.2},10)).not.toBeNull();
  });
  it('accepts a five-minute combined scene despite floating-point subtraction', () => {
    const first={...a,start:212.003,end:362.003};
    const second={...b,start:412.003,end:562.003};
    expect(planGaplessPair(first,second,600)?.selectedSeconds).toBeCloseTo(300);
    expect(planGaplessPair(first,{...second,end:562.004},600)).toBeNull();
  });
  it('rejects invalid coordinates and auditions beyond a five-minute potential scene', () => {
    expect(planGaplessPair({ ...a, start: NaN }, b, 120)).toBeNull();
    expect(planGaplessPair(a, { ...b, end: 140 }, 120)).toBeNull();
    expect(planGaplessPair(a, b, 0)).toBeNull();
    expect(planGaplessPair({ ...a, start: 0, end: 160 },
      { ...b, start: 170, end: 320 }, 400)).toBeNull();
  });
});
