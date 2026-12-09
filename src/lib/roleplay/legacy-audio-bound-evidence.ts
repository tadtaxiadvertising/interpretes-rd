import 'server-only';
import { getReusableBaseAudioPath } from '@/lib/roleplay-library';
import { privateClinicalObjectPath } from './private-clinical-reference';
import { getAdminRoleplayAudioExtension } from './admin-audio-extension';
import { ROLEPLAY_DIRECT_UPLOAD_MAX_FILE_BYTES } from './direct-upload-contract';
import { inspectLegacyAudioByteEquivalence } from './legacy-audio-byte-equivalence';

type ObjectIdentity = Readonly<{
  origin: string;
  bucket: 'roleplay-audio' | 'roleplay-audio-private';
  path: string;
}>;
type Scope = Readonly<{
  projectUrl: string;
  sourceUrl: string;
  destinationReference: string;
  mime: string;
  sizeBytes: number;
}>;
type ReadPort = (object: ObjectIdentity, signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>;
type BoundResult = Readonly<{ status: 'INVALID_SCOPE' | 'UNVERIFIED'; activationAuthorized: false }> |
  Readonly<{ status: 'MATCHED'; source: ObjectIdentity; destination: ObjectIdentity;
    mime: string; sizeBytes: number; sha256: string; activationAuthorized: false }>;

const fail = (status: 'INVALID_SCOPE' | 'UNVERIFIED'): BoundResult =>
  Object.freeze({ status, activationAuthorized: false });

/** Canonical review-only scope, not authorization or an object existence check. */
export function resolveLegacyAudioObjectPair(scope: Scope) {
  try {
    if (!scope) return null;
    // Snapshot primitive inputs before any asynchronous operation.
    const { projectUrl, sourceUrl, destinationReference, mime: expectedMime, sizeBytes: expectedSize } = scope;
    if (typeof projectUrl !== 'string' || typeof sourceUrl !== 'string' ||
        typeof destinationReference !== 'string' || typeof expectedMime !== 'string' ||
        projectUrl.length > 256 || sourceUrl.length > 2048 || destinationReference.length > 256 ||
        !Number.isSafeInteger(expectedSize) || expectedSize < 1 ||
        expectedSize > ROLEPLAY_DIRECT_UPLOAD_MAX_FILE_BYTES) return null;
    const project = new URL(projectUrl);
    if (project.protocol !== 'https:' || project.username || project.password ||
        project.pathname !== '/' || project.search || project.hash ||
        (projectUrl !== project.origin && projectUrl !== project.origin + '/')) return null;
    const sourcePath = getReusableBaseAudioPath(sourceUrl, project.origin);
    const destinationPath = privateClinicalObjectPath(destinationReference);
    const extension = getAdminRoleplayAudioExtension(expectedMime);
    if (!sourcePath || !destinationPath || !extension ||
        sourceUrl !== project.origin + '/storage/v1/object/public/roleplay-audio/' + sourcePath ||
        !sourcePath.endsWith('.' + extension) || !destinationPath.endsWith('.' + extension)) {
      return null;
    }
    const source: ObjectIdentity = Object.freeze({ origin: project.origin, bucket: 'roleplay-audio', path: sourcePath });
    const destination: ObjectIdentity = Object.freeze({ origin: project.origin, bucket: 'roleplay-audio-private', path: destinationPath });
    return Object.freeze({ source, destination, mime: expectedMime, sizeBytes: expectedSize });
  } catch {
    return null;
  }
}

/**
 * Bind synthetic/review evidence to exact object identities, never to a
 * caller's arbitrary URL. Only an authorized server caller may supply the
 * scope and a trusted read adapter. No default network transport, writes,
 * authorization, object-existence or immutability guarantee is provided.
 */
export async function inspectBoundLegacyAudio(
  scope: Scope, read: ReadPort, signal?: AbortSignal,
): Promise<BoundResult> {
  const pair = resolveLegacyAudioObjectPair(scope);
  if (!pair || typeof read !== 'function') return fail('INVALID_SCOPE');
  const { source, destination, mime, sizeBytes } = pair;
  try {
    const result = await inspectLegacyAudioByteEquivalence(sizeBytes,
      requestSignal => read(source, requestSignal),
      requestSignal => read(destination, requestSignal), signal);
    if (result.status !== 'MATCHED' || signal?.aborted) return fail('UNVERIFIED');
    return Object.freeze({ status: 'MATCHED', source, destination, mime, sizeBytes,
      sha256: result.sha256, activationAuthorized: false });
  } catch {
    return fail('UNVERIFIED');
  }
}
