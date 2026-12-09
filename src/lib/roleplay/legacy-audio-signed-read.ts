import 'server-only';
import { inspectBoundLegacyAudio } from './legacy-audio-bound-evidence';
import { requirePrivateRoleplayAudioBucket } from './private-audio-bucket-readiness';

type Scope = Parameters<typeof inspectBoundLegacyAudio>[0];
type Reader = Parameters<typeof inspectBoundLegacyAudio>[1];
type ObjectIdentity = Parameters<Reader>[0];
type Ports = Readonly<{
  // Trusted server configuration, not request data.
  origin: string;
  getBucket: (id: string, signal: AbortSignal) => Promise<{ data: unknown; error: unknown }>;
  sign: (object: ObjectIdentity, seconds: number, signal: AbortSignal) =>
    Promise<{ data: { signedUrl: string } | null; error: unknown }>;
  request: typeof fetch;
}>;

const unavailable = () => new Error('LEGACY_AUDIO_READ_UNAVAILABLE');
const unverified = () => Object.freeze({ status: 'UNVERIFIED' as const, activationAuthorized: false as const });

/**
 * Isolated read-only composition. Never call with client-supplied configuration
 * or an unauthorized scope. All provider calls are injected; no SDK, default
 * transport, credentials, runtime routes or writes are introduced.
 * The provider ports must honor cancellation and enforce transport deadlines.
 */
export async function inspectLegacyAudioViaSignedReads(scope: Scope, ports: Ports, requestSignal?: AbortSignal) {
  try {
    const input = Object.freeze({
      projectUrl: scope.projectUrl, sourceUrl: scope.sourceUrl,
      destinationReference: scope.destinationReference, mime: scope.mime, sizeBytes: scope.sizeBytes,
    });
    const { origin, getBucket, sign, request } = ports;
    if (typeof origin !== 'string' || typeof getBucket !== 'function' ||
        typeof sign !== 'function' || typeof request !== 'function') return unverified();
    const project = new URL(origin);
    if (project.protocol !== 'https:' || origin !== project.origin ||
        (input.projectUrl !== origin && input.projectUrl !== origin + '/')) return unverified();
    return await inspectBoundLegacyAudio(input, async (object, sharedSignal) => {
      const signal = AbortSignal.any([sharedSignal, AbortSignal.timeout(30_000)]);
      if (signal.aborted || object.origin !== origin) throw unavailable();
      // Fresh metadata before each read, including the final source recheck.
      await requirePrivateRoleplayAudioBucket({ getBucket: id => getBucket(id, signal) });
      if (signal.aborted) throw unavailable();
      const signed = await sign(object, 120, signal);
      if (signal.aborted || signed.error !== null || typeof signed.data?.signedUrl !== 'string') throw unavailable();
      const raw = signed.data.signedUrl;
      if (raw.length > 4096) throw unavailable();
      const url = new URL(raw);
      const token = url.searchParams.get('token');
      const prefix = origin + '/storage/v1/object/sign/' + object.bucket + '/' + object.path;
      // Accept only one nonempty canonical token; no transform, download,
      // duplicate parameter, normalized path alias or foreign origin.
      if (!token || !/^[A-Za-z0-9._-]+$/.test(token) ||
          raw !== prefix + '?token=' + token || url.href !== raw) throw unavailable();
      const response = await request(raw, {
        method: 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit',
        signal, headers: { 'Accept-Encoding': 'identity', 'Cache-Control': 'no-cache' },
      });
      const length = response.headers.get('content-length');
      const encoding = response.headers.get('content-encoding');
      const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      if (signal.aborted || response.status !== 200 || response.redirected || response.url !== raw ||
          !response.body || response.headers.has('content-range') ||
          (encoding !== null && encoding !== 'identity') || mime !== input.mime ||
          (length !== null && (!/^\d+$/.test(length) || Number(length) !== input.sizeBytes))) {
        try { await response.body?.cancel(); } catch { /* fixed failure */ }
        throw unavailable();
      }
      // The downstream streaming verifier checks actual byte count and hash.
      return response.body;
    }, requestSignal);
  } catch {
    return unverified();
  }
}
