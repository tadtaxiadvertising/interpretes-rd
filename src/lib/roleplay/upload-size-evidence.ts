/** Exact byte-count evidence only; not a cryptographic content check. */
export function matchesExpectedAudioSize(raw: unknown, expected: number, maximum: number): boolean {
  if (!Number.isSafeInteger(expected) || expected <= 0 ||
      !Number.isSafeInteger(maximum) || expected > maximum) return false;
  const actual = typeof raw === 'number' ? raw :
    typeof raw === 'string' && /^[1-9][0-9]*$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(actual) && actual === expected;
}
