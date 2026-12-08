import 'server-only';

type IdentityPair = Readonly<{ previous: string; replacement: string }>;
type FailureCode = 'INVALID_INPUT' | 'MISSING_SOURCE' | 'SOURCE_AMBIGUOUS' | 'DESTINATION_AMBIGUOUS' | 'DESTINATION_OCCUPIED';
type Plan = Readonly<{ status: 'PREPARED'; pairs: readonly IdentityPair[]; activationAuthorized: false }>
  | Readonly<{ status: FailureCode; activationAuthorized: false }>;

const MAX_IDENTITIES = 100_000;
const fingerprint = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/.test(value);

const fail = (status: FailureCode): Plan => Object.freeze({ status, activationAuthorized: false });

/**
 * Review-only bijection of already-computed snapshot fingerprints.
 * The caller must eventually supply complete current catalog identities AND
 * all archive/topic keys (including detached metadata). This helper cannot
 * prove completeness, byte equivalence, source/destination existence, or
 * authority to write. A repeated identical pair represents shared snapshots.
 * No SQL, Storage, secrets, or runtime integration.
 */
export function prepareLibraryIdentityMigration(
  proposed: readonly IdentityPair[],
  currentCatalog: readonly string[],
  metadataKeys: readonly string[],
): Plan {
  if (!Array.isArray(proposed) || !Array.isArray(currentCatalog) || !Array.isArray(metadataKeys) ||
      proposed.length === 0 || proposed.length > MAX_IDENTITIES ||
      currentCatalog.length > MAX_IDENTITIES || metadataKeys.length > MAX_IDENTITIES)
    return fail('INVALID_INPUT');

  const catalog = new Set<string>();
  const occupied = new Set<string>();
  for (const key of currentCatalog) {
    if (!fingerprint(key)) return fail('INVALID_INPUT');
    catalog.add(key);
    occupied.add(key);
  }
  for (const key of metadataKeys) {
    if (!fingerprint(key)) return fail('INVALID_INPUT');
    occupied.add(key);
  }
  const forward = new Map<string, string>();
  const reverse = new Map<string, string>();
  for (const pair of proposed) {
    if (!pair || typeof pair !== 'object') return fail('INVALID_INPUT');
    const { previous, replacement } = pair;
    if (!fingerprint(previous) || !fingerprint(replacement) || previous === replacement)
      return fail('INVALID_INPUT');
    if (!catalog.has(previous)) return fail('MISSING_SOURCE');
    if (occupied.has(replacement)) return fail('DESTINATION_OCCUPIED');
    if (forward.has(previous) && forward.get(previous) !== replacement)
      return fail('SOURCE_AMBIGUOUS');
    if (reverse.has(replacement) && reverse.get(replacement) !== previous)
      return fail('DESTINATION_AMBIGUOUS');
    forward.set(previous, replacement);
    reverse.set(replacement, previous);
  }
  const pairs = [...forward].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([previous, replacement]) => Object.freeze({ previous, replacement }));
  return Object.freeze({ status: 'PREPARED', pairs: Object.freeze(pairs), activationAuthorized: false });
}
