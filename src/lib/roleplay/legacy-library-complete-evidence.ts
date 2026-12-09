import 'server-only';
import { getRoleplaySnapshotHash, type ReusableRoleplayScenario } from '@/lib/roleplay-library';
import { ROLEPLAY_MAX_SCENARIOS } from '@/lib/roleplay-limits';
import { resolveLegacyAudioObjectPair } from './legacy-audio-bound-evidence';
import { prepareLibraryIdentityMigration } from './library-identity-migration-plan';

type Evidence = Readonly<{
  sourceUrl: string;
  destinationReference: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  requestId: string;
  expectedVersion: number;
  latest: Readonly<{
    requestId: string;
    version: number;
    outcome: 'MATCHED' | 'RECONCILIATION_REQUIRED';
    observedSize: number | null;
    observedDigest: string | null;
  }>;
}>;
type Failure = 'INVALID_INPUT' | 'INCOMPLETE_EVIDENCE' | 'UNVERIFIED' | 'CONFLICT';
const fail = (status: Failure) => Object.freeze({ status, activationAuthorized: false as const });
const digest = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 36 &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

/**
 * Review-only completeness check for ONE trusted legacy snapshot. A future
 * caller must supply claims and their actual latest observations read together
 * with the snapshot and complete catalog/metadata inventory under appropriate
 * locks. Expected versions come from an earlier reviewed plan, never the client.
 * This helper cannot authenticate observations, prove freshness, fence object
 * versions, establish global coverage or authorize publication.
 */
export function prepareCompleteLegacyLibraryEvidence(
  projectUrl: string,
  scenarios: readonly ReusableRoleplayScenario[],
  evidence: readonly Evidence[],
  currentCatalog: readonly string[],
  metadataKeys: readonly string[],
) {
  try {
    if (!Array.isArray(scenarios) || scenarios.length < 1 || scenarios.length > ROLEPLAY_MAX_SCENARIOS ||
        !Array.isArray(evidence) || evidence.length < 1 || evidence.length > ROLEPLAY_MAX_SCENARIOS)
      return fail('INVALID_INPUT');
    const orders = new Set<number>();
    const sources = new Set<string>();
    for (const scenario of scenarios) {
      if (!scenario || !Number.isSafeInteger(scenario.order) || scenario.order < 0 ||
          orders.has(scenario.order) || typeof scenario.baseAudioUrl !== 'string')
        return fail('INVALID_INPUT');
      orders.add(scenario.order);
      sources.add(scenario.baseAudioUrl);
    }
    const bySource = new Map<string, Readonly<{ reference: string; requestId: string; version: number }>>();
    const destinations = new Set<string>();
    const requests = new Set<string>();
    for (const row of evidence) {
      if (!row || !sources.has(row.sourceUrl)) return fail('INCOMPLETE_EVIDENCE');
      const pair = resolveLegacyAudioObjectPair({ projectUrl, sourceUrl: row.sourceUrl,
        destinationReference: row.destinationReference, mime: row.mime, sizeBytes: row.sizeBytes });
      if (!pair || !digest(row.sha256) || !uuid(row.requestId) ||
          !Number.isSafeInteger(row.expectedVersion) || row.expectedVersion < 1 ||
          row.expectedVersion > 2147483647) return fail('INVALID_INPUT');
      if (bySource.has(row.sourceUrl) || destinations.has(pair.destination.path) ||
          requests.has(row.requestId)) return fail('CONFLICT');
      const latest = row.latest;
      if (!latest || latest.requestId !== row.requestId || latest.version !== row.expectedVersion ||
          latest.outcome !== 'MATCHED' || latest.observedSize !== pair.sizeBytes ||
          latest.observedDigest !== row.sha256) return fail('UNVERIFIED');
      destinations.add(pair.destination.path);
      requests.add(row.requestId);
      bySource.set(row.sourceUrl, Object.freeze({ reference: row.destinationReference,
        requestId: row.requestId, version: latest.version }));
    }
    if (bySource.size !== sources.size) return fail('INCOMPLETE_EVIDENCE');
    // Derive the replacement rather than accepting arbitrary replacement
    // metadata from a caller. Preserve every existing snapshot field.
    const replacement = scenarios.map(scenario => ({
      ...scenario, baseAudioUrl: bySource.get(scenario.baseAudioUrl)!.reference,
    }));
    const previous = getRoleplaySnapshotHash([...scenarios]);
    const next = getRoleplaySnapshotHash(replacement);
    const plan = prepareLibraryIdentityMigration([{ previous, replacement: next }], currentCatalog, metadataKeys);
    if (plan.status !== 'PREPARED') return fail('CONFLICT');
    const bindings = [...scenarios].sort((a,b) => a.order-b.order).map(scenario => {
      const item = bySource.get(scenario.baseAudioUrl)!;
      return Object.freeze({ order: scenario.order, destinationReference: item.reference,
        requestId: item.requestId, observationVersion: item.version });
    });
    return Object.freeze({ status: 'PREPARED' as const, previous, replacement: next,
      bindings: Object.freeze(bindings), activationAuthorized: false as const });
  } catch {
    return fail('INVALID_INPUT');
  }
}
