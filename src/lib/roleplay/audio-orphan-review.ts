import 'server-only';

export type AudioOrphanObservation = Readonly<{
  scopeId: string;
  bucket: 'roleplay-audio';
  observedAtMs: number;
  inventoryComplete: boolean;
  referenceCoverageComplete: boolean;
  writersQuiesced: boolean;
  uncertainOperations: boolean;
  object: Readonly<{ path: string; sizeBytes: number; version: string; updatedAtMs: number }>;
  referenceCount: number;
  sourcePath: string;
  sourcePresent: boolean;
  jobStatus: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  responseStatus: 'UPLOADED' | 'PROCESSING' | 'READY' | 'FAILED';
  responseSourcePath: string;
  publishedPath: string;
  publishedPresent: boolean;
}>;

type Verdict = 'UNRESOLVED' | 'REFERENCED' | 'ACTIVE' | 'REVIEW_ONLY';
const result = (status: Verdict) => Object.freeze({
  status, deletionAuthorized: false as const, mutationAuthorized: false as const,
});
const hour = 60 * 60 * 1000;
// Conservative rehearsal defaults, not a retention policy or deletion SLA.
const minimumAge = 24 * hour;
const minimumGap = hour;
const maximumFreshness = 5 * 60 * 1000;
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const key = (v: unknown): v is string => typeof v === 'string' && v.length <= 512 &&
  v.split('/').every(part => /^[A-Za-z0-9_.-]+$/.test(part) && part !== '.' && part !== '..');
const version = (v: unknown): v is string => typeof v === 'string' && v.length > 0 &&
  v.length <= 256 && !/[\x00-\x20\x7f]/.test(v);

// Recognize only the current worker's randomUUID attempt naming convention.
// Never treat arbitrary legacy MP3s, base audio, or other buckets as attempts.
function attemptOf(path: string, source: string): boolean {
  if (!/\.webm$/i.test(source)) return false;
  const prefix = source.slice(0, -5) + '.';
  return path.startsWith(prefix) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.mp3$/.test(path.slice(prefix.length));
}

function valid(o: AudioOrphanObservation, now: number): boolean {
  return !!o && o.bucket === 'roleplay-audio' &&
    typeof o.scopeId === 'string' && /^[a-f0-9]{64}$/.test(o.scopeId) &&
    time(o.observedAtMs) && o.observedAtMs <= now &&
    !!o.object && key(o.object.path) && version(o.object.version) &&
    Number.isSafeInteger(o.object.sizeBytes) && o.object.sizeBytes > 0 &&
    time(o.object.updatedAtMs) && o.object.updatedAtMs <= o.observedAtMs &&
    Number.isSafeInteger(o.referenceCount) && o.referenceCount >= 0 &&
    key(o.sourcePath) && attemptOf(o.object.path, o.sourcePath) &&
    ['PENDING','PROCESSING','COMPLETED','FAILED'].includes(o.jobStatus) &&
    ['UPLOADED','PROCESSING','READY','FAILED'].includes(o.responseStatus);
}

/**
 * Pure, staged evidence classifier. No DB/Storage adapter, enumeration,
 * network, logging or mutation. The trusted caller must establish scope,
 * complete cross-consumer reference coverage, authoritative object versions,
 * writer containment and independent stable observations. These claims
 * cannot be verified by this function. REVIEW_ONLY never means safe to delete.
 * No object paths, versions or identifiers are returned.
 */
export function classifyAudioOrphanReview(
  first: AudioOrphanObservation,
  second: AudioOrphanObservation,
  now: number,
) {
  try {
    if (!time(now) || !valid(first, now) || !valid(second, now) ||
        first.scopeId !== second.scopeId ||
        first.object.path !== second.object.path ||
        first.sourcePath !== second.sourcePath) return result('UNRESOLVED');

    // Positive references and active jobs dominate any orphan hypothesis.
    if (first.referenceCount > 0 || second.referenceCount > 0 ||
        first.publishedPath === first.object.path || second.publishedPath === second.object.path)
      return result('REFERENCED');
    if ([first, second].some(o => o.jobStatus === 'PENDING' || o.jobStatus === 'PROCESSING' ||
        o.responseStatus === 'PROCESSING')) return result('ACTIVE');

    if (second.observedAtMs - first.observedAtMs < minimumGap ||
        now - second.observedAtMs > maximumFreshness ||
        first.observedAtMs - first.object.updatedAtMs < minimumAge ||
        first.object.version !== second.object.version ||
        first.object.sizeBytes !== second.object.sizeBytes ||
        first.object.updatedAtMs !== second.object.updatedAtMs ||
        first.publishedPath !== second.publishedPath ||
        ![first, second].every(o =>
          o.inventoryComplete === true && o.referenceCoverageComplete === true &&
          o.writersQuiesced === true && o.uncertainOperations === false &&
          o.sourcePresent === true && o.publishedPresent === true &&
          o.jobStatus === 'COMPLETED' && o.responseStatus === 'READY' &&
          o.responseSourcePath === o.sourcePath &&
          key(o.publishedPath) && attemptOf(o.publishedPath, o.sourcePath)
        )) return result('UNRESOLVED');
    return result('REVIEW_ONLY');
  } catch {
    return result('UNRESOLVED');
  }
}
