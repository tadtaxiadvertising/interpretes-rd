import { describe, expect, it } from 'vitest';
import { matchesExpectedAudioSize } from './upload-size-evidence';

describe('matchesExpectedAudioSize', () => {
  it.each([123, '123'])('accepts an exact positive integer size: %s', raw => {
    expect(matchesExpectedAudioSize(raw, 123, 1024)).toBe(true);
  });
  it.each([undefined, null, true, '', ' 123', '123.0', '1.23e2', 0, -1, 122, 124, NaN, Infinity, 123.5, {}])('rejects missing, malformed or mismatched metadata: %s', raw => {
    expect(matchesExpectedAudioSize(raw, 123, 1024)).toBe(false);
  });
  it('rejects invalid expected sizes and limits', () => {
    for (const expected of [0, -1, 1.5, 1025, NaN, Infinity]) {
      expect(matchesExpectedAudioSize(expected, expected, 1024)).toBe(false);
    }
    expect(matchesExpectedAudioSize(123, 123, NaN)).toBe(false);
  });
});
