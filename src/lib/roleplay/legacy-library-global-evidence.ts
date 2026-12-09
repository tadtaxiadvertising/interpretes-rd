import 'server-only';
import { getRoleplaySnapshotHash, type ReusableRoleplayScenario } from '@/lib/roleplay-library';
import { ROLEPLAY_MAX_SCENARIOS } from '@/lib/roleplay-limits';
import { prepareCompleteLegacyLibraryEvidence } from './legacy-library-complete-evidence';
import { prepareLibraryIdentityMigration } from './library-identity-migration-plan';
import { privateClinicalObjectPath } from './private-clinical-reference';

type Evidence = Parameters<typeof prepareCompleteLegacyLibraryEvidence>[2][number];
type Snapshot = Readonly<{ sessionId: string; scenarios: readonly ReusableRoleplayScenario[] }>;
type Inventory = Readonly<{ sessionId: string; fingerprint: string }>;
type Prepared = Extract<ReturnType<typeof prepareCompleteLegacyLibraryEvidence>, { status: 'PREPARED' }>;
type Failure = 'INVALID_INPUT' | 'INCOMPLETE_SCOPE' | 'STALE_SNAPSHOT' | 'UNVERIFIED' | 'CONFLICT';
const fail = (status: Failure) => Object.freeze({ status, activationAuthorized: false as const });
const MAX_SESSIONS = 1000;
const MAX_OBJECTS = MAX_SESSIONS * ROLEPLAY_MAX_SCENARIOS;
const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 1 && value.length <= 256 && !/[\x00-\x20\x7f]/.test(value);
const validHash = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value);

/**
 * Review-only global reconciliation of a supplied cohort. Inventory must be
 * independently enumerated from ALL affected sessions, including duplicate
 * snapshots, and occupied private references from ALL existing consumers.
 * Full current catalog and detached metadata keys are also required.
 * No DB reads/writes, provider access, authorization or activation.
 */
export function prepareGlobalLegacyLibraryEvidence(
  projectUrl: string,
  snapshots: readonly Snapshot[],
  expectedInventory: readonly Inventory[],
  evidence: readonly Evidence[],
  currentCatalog: readonly string[],
  metadataKeys: readonly string[],
  occupiedPrivateReferences: readonly string[],
) {
  try {
    if (!Array.isArray(snapshots) || snapshots.length < 1 || snapshots.length > MAX_SESSIONS ||
        !Array.isArray(expectedInventory) || expectedInventory.length !== snapshots.length ||
        !Array.isArray(evidence) || evidence.length < 1 || evidence.length > MAX_OBJECTS ||
        !Array.isArray(occupiedPrivateReferences) || occupiedPrivateReferences.length > 100000)
      return fail('INVALID_INPUT');
    const expected = new Map<string, string>();
    for (const entry of expectedInventory) {
      if (!entry || !validId(entry.sessionId) || !validHash(entry.fingerprint) || expected.has(entry.sessionId))
        return fail('INVALID_INPUT');
      expected.set(entry.sessionId, entry.fingerprint);
    }
    const occupied = new Set<string>();
    for (const reference of occupiedPrivateReferences) {
      if (typeof reference !== 'string') return fail('INVALID_INPUT');
      const path = privateClinicalObjectPath(reference);
      if (!path) return fail('INVALID_INPUT');
      occupied.add(path);
    }
    const bySource = new Map<string, Evidence>();
    const destinationPaths = new Set<string>();
    const requestIds = new Set<string>();
    for (const row of evidence) {
      if (!row || typeof row.sourceUrl !== 'string' || typeof row.destinationReference !== 'string' ||
          !validId(row.requestId)) return fail('INVALID_INPUT');
      const destination = privateClinicalObjectPath(row.destinationReference);
      if (!destination) return fail('INVALID_INPUT');
      if (bySource.has(row.sourceUrl) || destinationPaths.has(destination) ||
          requestIds.has(row.requestId) || occupied.has(destination)) return fail('CONFLICT');
      bySource.set(row.sourceUrl, row);
      destinationPaths.add(destination);
      requestIds.add(row.requestId);
    }
    const seenSessions = new Set<string>();
    const usedSources = new Set<string>();
    const sessions: Readonly<{ sessionId: string; plan: Prepared }>[] = [];
    const proposed: { previous: string; replacement: string }[] = [];
    for (const snapshot of snapshots) {
      if (!snapshot || !validId(snapshot.sessionId) || seenSessions.has(snapshot.sessionId))
        return fail('INVALID_INPUT');
      if (!expected.has(snapshot.sessionId)) return fail('INCOMPLETE_SCOPE');
      if (!Array.isArray(snapshot.scenarios) || snapshot.scenarios.length < 1 ||
          snapshot.scenarios.length > ROLEPLAY_MAX_SCENARIOS) return fail('INVALID_INPUT');
      const previous = getRoleplaySnapshotHash([...snapshot.scenarios]);
      if (previous !== expected.get(snapshot.sessionId)) return fail('STALE_SNAPSHOT');
      const subset: Evidence[] = [];
      const distinct = new Set<string>();
      for (const scenario of snapshot.scenarios) {
        if (!scenario || typeof scenario.baseAudioUrl !== 'string') return fail('INVALID_INPUT');
        if (distinct.has(scenario.baseAudioUrl)) continue;
        const row = bySource.get(scenario.baseAudioUrl);
        if (!row) return fail('INCOMPLETE_SCOPE');
        distinct.add(scenario.baseAudioUrl);
        usedSources.add(scenario.baseAudioUrl);
        subset.push(row);
      }
      // Global collision checking is performed once after deriving every
      // replacement; avoid repeatedly scanning the entire catalog.
      const plan = prepareCompleteLegacyLibraryEvidence(projectUrl, snapshot.scenarios, subset, [previous], []);
      if (plan.status !== 'PREPARED') return fail('UNVERIFIED');
      sessions.push(Object.freeze({ sessionId: snapshot.sessionId, plan }));
      proposed.push({ previous: plan.previous, replacement: plan.replacement });
      seenSessions.add(snapshot.sessionId);
    }
    if (seenSessions.size !== expected.size || usedSources.size !== bySource.size)
      return fail('INCOMPLETE_SCOPE');
    const identities = prepareLibraryIdentityMigration(proposed, currentCatalog, metadataKeys);
    if (identities.status !== 'PREPARED') return fail('CONFLICT');
    sessions.sort((a,b) => a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0);
    return Object.freeze({ status: 'PREPARED' as const, sessions: Object.freeze(sessions),
      identities: identities.pairs, distinctObjects: usedSources.size, activationAuthorized: false as const });
  } catch {
    return fail('INVALID_INPUT');
  }
}
