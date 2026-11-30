import 'server-only';
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { TranscriptionError } from './groq';
import {
  STUDIO_SOURCE_MAX_BYTES,
  STUDIO_SOURCE_MIME,
  STUDIO_TRANSCRIPTION_BUCKET,
  studioSourcePath,
  validStudioBucket,
} from './private-source';

type Database = Pick<Pool, 'query'>;
type Storage = {
  getBucket(id: string): Promise<{ data: unknown; error: unknown }>;
  from(id: string): {
    createSignedUrl(path: string, seconds: number): Promise<{ data: { signedUrl: string } | null; error: unknown }>;
  };
};
type Job = {
  id: string;
  token: string;
  source_kind: string;
  source_id: string;
  source_sha256: string;
  attempts: number;
};
type SourceRow = { id: string; format: string; byte_count: number; sha256: string };
type Env = Record<string, string | undefined>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha256Pattern = /^[0-9a-f]{64}$/;
// A claimed job is the authority: no user session, role or client URL is used.
const AUTHORIZED_SOURCE = `
  SELECT s.id, s.format, s.byte_count, s.sha256
  FROM transcription_private.jobs j
  JOIN transcription_private.studio_sources s
    ON s.id=j.source_id::uuid AND s.sha256=j.source_sha256
  WHERE j.id=$1 AND j.lease_token=$2 AND j.status IN ('PREPARING','PROCESSING')
    AND j.source_kind='audio_studio' AND s.status='READY'
    AND s.synthetic_confirmed AND s.expires_at>statement_timestamp()`;

function serviceSourceFlags(env: Env, signal?: AbortSignal): boolean {
  return env.TRANSCRIPTION_ENABLED === 'true' && env.TRANSCRIPTION_WORKER_ENABLED === 'true' &&
    env.TRANSCRIPTION_PRIVATE_SOURCE_ENABLED === 'true' && env.TRANSCRIPTION_STORAGE_APPROVED === 'true' &&
    env.TRANSCRIPTION_STORAGE_MAINTENANCE !== 'true' && !signal?.aborted;
}

// Cheap reauthorization for every fragment dispatch. The claimed job lease and
// the immutable source revision remain the only authority; no user role,
// cookie or client URL is accepted.
export async function verifyServiceStudioSource(
  db: Database,
  job: Job,
  env: Env = process.env,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!serviceSourceFlags(env, signal) || !uuid.test(job.id) || !uuid.test(job.token) ||
      !uuid.test(job.source_id) || !sha256Pattern.test(job.source_sha256) ||
      job.source_kind !== 'audio_studio') return false;
  try {
    const [row] = (await db.query<SourceRow>(AUTHORIZED_SOURCE, [job.id, job.token])).rows;
    return !!row && row.id === job.source_id && row.sha256 === job.source_sha256 && !signal?.aborted;
  } catch {
    return false;
  }
}

// Server-side loader for an autonomous worker. It never returns the signed URL
// and only accepts MP3: the single-job processor inspects duration directly
// instead of decoding the whole recording twice.
export async function loadServiceStudioSource(
  db: Database,
  storage: Storage,
  projectUrl: string,
  job: Job,
  env: Env = process.env,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<{ audio: Blob; format: 'mp3'; sha256: string }> {
  if (!serviceSourceFlags(env, signal)) {
    throw new TranscriptionError('service_source_blocked');
  }
  if (!uuid.test(job.id) || !uuid.test(job.token) || !uuid.test(job.source_id) ||
      !sha256Pattern.test(job.source_sha256) || job.source_kind !== 'audio_studio') {
    throw new TranscriptionError('invalid_service_job');
  }
  try {
    const [source] = (await db.query<SourceRow>(AUTHORIZED_SOURCE, [job.id, job.token])).rows;
    if (!source || source.id !== job.source_id || source.sha256 !== job.source_sha256 ||
        source.format !== 'mp3' || source.byte_count < 1 || source.byte_count > STUDIO_SOURCE_MAX_BYTES) {
      throw new TranscriptionError('service_source_unavailable');
    }
    const origin = new URL(projectUrl);
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash) {
      throw new TranscriptionError('service_source_unavailable');
    }
    const bucket = await storage.getBucket(STUDIO_TRANSCRIPTION_BUCKET);
    if (bucket.error || !validStudioBucket(bucket.data) || signal?.aborted) {
      throw new TranscriptionError('service_source_unavailable');
    }
    const path = studioSourcePath({
      id: source.id, format: source.format, byte_count: source.byte_count, sha256: source.sha256,
    });
    const signed = await storage.from(STUDIO_TRANSCRIPTION_BUCKET).createSignedUrl(path, 120);
    const url = signed.data?.signedUrl ? new URL(signed.data.signedUrl) : null;
    if (signed.error || !url || url.origin !== origin.origin || url.username || url.password || url.hash ||
        url.pathname !== origin.pathname.replace(/\/$/, '') +
          '/storage/v1/object/sign/' + STUDIO_TRANSCRIPTION_BUCKET + '/' + path ||
        !url.searchParams.get('token')) {
      throw new TranscriptionError('service_source_unavailable');
    }
    const timeout = AbortSignal.timeout(30_000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await fetcher(url, {
      signal: requestSignal, redirect: 'error', cache: 'no-store',
      headers: { 'Accept-Encoding': 'identity' },
    });
    const length = response.headers.get('content-length');
    const encoding = response.headers.get('content-encoding');
    if (response.status !== 200 || !response.body || (encoding && encoding !== 'identity') ||
        (length !== null && (!/^\d+$/.test(length) || Number(length) !== source.byte_count))) {
      await response.body?.cancel().catch(() => {});
      throw new TranscriptionError('service_source_unavailable');
    }
    const reader = response.body.getReader();
    const buffer = new Uint8Array(source.byte_count);
    const hash = createHash('sha256');
    let offset = 0;
    try {
      for (;;) {
        if (requestSignal.aborted) throw new TranscriptionError('service_source_unavailable');
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength > buffer.length - offset) throw new TranscriptionError('service_source_unavailable');
        buffer.set(value, offset);
        hash.update(value);
        offset += value.byteLength;
      }
      if (offset !== buffer.length || hash.digest('hex') !== source.sha256) {
        throw new TranscriptionError('service_source_unavailable');
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    // Reauthorize after storage I/O: revocation or lease loss must stop dispatch.
    const current = await db.query(AUTHORIZED_SOURCE, [job.id, job.token]);
    if (current.rowCount !== 1 || signal?.aborted) throw new TranscriptionError('service_source_unavailable');
    return {
      audio: new Blob([buffer], { type: STUDIO_SOURCE_MIME.mp3 }),
      format: 'mp3',
      sha256: source.sha256,
    };
  } catch {
    throw new TranscriptionError('service_source_unavailable');
  }
}
