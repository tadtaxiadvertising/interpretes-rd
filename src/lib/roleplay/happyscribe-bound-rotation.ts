import 'server-only';
import { performance } from 'node:perf_hooks';
import { prepareHappyScribeRotation, type HappyScribeRotationPlan } from './happyscribe-rotation-plan';
import { probeHappyScribeRotationCandidate, type CandidateProbeResult } from './happyscribe-candidate-probe';

// Staged composition only. No persistence, runtime endpoint, default
// transport, authentication decision or authorization to activate.
export const ROTATION_PREPARATION_TTL_MS = 60_000;

type Scope = Readonly<{
  actorId: string;
  organizationId: string;
  recordId: number;
  storedCiphertext: string;
}>;
type Preparation = Readonly<Scope & {
  originalKey: string;
  replacementKey: string;
  replacementToken: string;
}>;
export type BoundRotationHandle = Readonly<{
  status: 'PREPARED';
  activationAuthorized: false;
}>;
type PreparationResult = BoundRotationHandle | Readonly<{
  status: 'INVALID_SCOPE' | 'CRYPTO_PREPARATION_FAILED' |
    Exclude<CandidateProbeResult['status'], 'LISTING_ACCEPTED'>;
  activationAuthorized: false;
}>;

const prepared = new WeakMap<BoundRotationHandle, {
  scope: Scope;
  plan: HappyScribeRotationPlan;
  expiresAt: number;
}>();

function validScope(scope: Scope): boolean {
  return typeof scope.actorId === 'string' && scope.actorId.length >= 1 &&
    scope.actorId.length <= 256 && scope.actorId.trim() === scope.actorId &&
    !/[\u0000-\u001f\u007f]/.test(scope.actorId) &&
    typeof scope.organizationId === 'string' &&
    /^\d{1,30}$/.test(scope.organizationId) && !/\D/.test(scope.organizationId) &&
    Number.isSafeInteger(scope.recordId) && scope.recordId > 0 &&
    scope.recordId <= 2147483647 &&
    typeof scope.storedCiphertext === 'string' && scope.storedCiphertext.length > 0 &&
    scope.storedCiphertext.length <= 12000;
}

export async function prepareBoundHappyScribeRotation(
  input: Preparation, transport: typeof fetch,
): Promise<PreparationResult> {
  // Snapshot primitives before the first await. Neither mutation of input
  // during the probe nor an externally supplied success can substitute them.
  const { actorId, organizationId, recordId, storedCiphertext,
    originalKey, replacementKey, replacementToken } = input;
  const scope = Object.freeze({ actorId, organizationId, recordId, storedCiphertext });
  if (!validScope(scope)) return Object.freeze({ status: 'INVALID_SCOPE', activationAuthorized: false });

  let plan: HappyScribeRotationPlan;
  try {
    plan = prepareHappyScribeRotation({
      storedCiphertext, originalKey, replacementKey, replacementToken,
    });
  } catch {
    return Object.freeze({ status: 'CRYPTO_PREPARATION_FAILED', activationAuthorized: false });
  }
  const probe = await probeHappyScribeRotationCandidate({
    token: replacementToken, organizationId,
  }, transport);
  if (probe.status !== 'LISTING_ACCEPTED')
    return Object.freeze({ status: probe.status, activationAuthorized: false });

  // Process-local identity, not a serializable receipt. Only this module
  // can associate the exact frozen plan with the successful probe.
  const handle: BoundRotationHandle = Object.freeze({ status: 'PREPARED', activationAuthorized: false });
  prepared.set(handle, {
    scope, plan, expiresAt: performance.now() + ROTATION_PREPARATION_TTL_MS,
  });
  return handle;
}

/** One-time retrieval for a future trusted orchestrator. No write permitted
 * by this helper; the caller must separately authorize and perform a CAS
 * against a fresh database snapshot inside the reviewed operational flow. */
export function takeBoundHappyScribeRotation(
  handle: BoundRotationHandle, current: Scope,
): HappyScribeRotationPlan | null {
  const entry = prepared.get(handle);
  if (!entry) return null;
  if (performance.now() >= entry.expiresAt) {
    prepared.delete(handle);
    return null;
  }
  if (!validScope(current) ||
      current.actorId !== entry.scope.actorId ||
      current.organizationId !== entry.scope.organizationId ||
      current.recordId !== entry.scope.recordId ||
      current.storedCiphertext !== entry.scope.storedCiphertext) return null;
  prepared.delete(handle);
  return entry.plan;
}
