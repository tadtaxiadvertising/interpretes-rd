// @vitest-environment node
//
// Synthetic end-to-end flow for the private Studio transcription.
// Optional: only runs when TRANSCRIPTION_E2E_DATABASE_URL points to a
// disposable PostgreSQL database with the transcription migrations applied.
// No network, no real provider, no real bucket, no production credentials.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import ffmpegPath from 'ffmpeg-static';
import { Pool } from 'pg';
import { uploadPrivateStudioSource } from './private-source-upload';
import { createTranscriptionJobs } from './jobs';
import { runOneServiceTranscriptionJob } from './service-worker';
import { processStudioFragment } from './fragment-processor';
import { createFragmentLedger } from './fragment-ledger';
import { readStudioTranscriptionResult } from './studio-result';
import { readStudioTranscriptionStatus } from './studio-status';
import { reviewStudioTranscription } from './studio-text-review';
import { STUDIO_SOURCE_MAX_BYTES, STUDIO_TRANSCRIPTION_BUCKET } from './studio-source-contract';
import { withDecodedTranscriptionAudio } from './local-decoder';

const databaseUrl = process.env.TRANSCRIPTION_E2E_DATABASE_URL;
const owner = `admin-e2e-${randomUUID()}`;
const projectUrl = 'https://studio.test';

const env: Record<string, string> = {
  TRANSCRIPTION_ENABLED: 'true',
  TRANSCRIPTION_FREE_ONLY: 'true',
  TRANSCRIPTION_WORKER_ENABLED: 'true',
  TRANSCRIPTION_PRIVATE_SOURCE_ENABLED: 'true',
  TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED: 'true',
  TRANSCRIPTION_STORAGE_APPROVED: 'true',
  TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED: 'true',
  TRANSCRIPTION_STORAGE_MAINTENANCE: 'false',
  TRANSCRIPTION_STORAGE_BUDGET_BYTES: String(STUDIO_SOURCE_MAX_BYTES),
  GROQ_FREE_TIER_CONFIRMED: 'true',
  GROQ_EXTERNAL_AUDIO_APPROVED: 'true',
  GROQ_TRANSCRIPTION_MODEL: 'whisper-large-v3-turbo',
};

const pool = databaseUrl ? new Pool({ connectionString: databaseUrl, max: 2 }) : null;

afterAll(async () => {
  await pool?.end();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// 301 s produces two real chunks (300 s + 1 s) without overlapping intervals.
function syntheticMp3(duration = 301): Uint8Array {
  if (!ffmpegPath) throw Error('FFmpeg required for the synthetic E2E');
  const encoded = spawnSync(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`,
    '-ac', '1', '-ar', '16000', '-b:a', '64k', '-f', 'mp3', 'pipe:1',
  ], { maxBuffer: 20_000_000 });
  if (encoded.status !== 0) throw Error('Synthetic MP3 encoding failed');
  return Uint8Array.from(encoded.stdout);
}

function storageFixture(objects: Map<string, Uint8Array>) {
  const bucket = {
    id: STUDIO_TRANSCRIPTION_BUCKET,
    name: STUDIO_TRANSCRIPTION_BUCKET,
    public: false,
    file_size_limit: STUDIO_SOURCE_MAX_BYTES,
    allowed_mime_types: ['audio/mpeg', 'audio/wav', 'audio/flac', 'audio/ogg', 'audio/webm', 'audio/mp4'],
  };
  return {
    getBucket: async () => ({ data: bucket, error: null }),
    from: () => ({
      upload: async (path: string, body: Blob, options: { upsert: boolean }) => {
        if (options.upsert !== false || objects.has(path)) return { data: null, error: 'exists' };
        objects.set(path, new Uint8Array(await body.arrayBuffer()));
        return { data: { path }, error: null };
      },
      createSignedUrl: async (path: string) => ({
        data: { signedUrl: `${projectUrl}/storage/v1/object/sign/${STUDIO_TRANSCRIPTION_BUCKET}/${path}?token=synthetic` },
        error: null,
      }),
    }),
  };
}

function fetchFixture(objects: Map<string, Uint8Array>) {
  return async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const prefix = `/storage/v1/object/sign/${STUDIO_TRANSCRIPTION_BUCKET}/`;
    if (url.origin !== projectUrl || !url.pathname.startsWith(prefix) || !url.searchParams.get('token')) {
      return new Response(null, { status: 403 });
    }
    const bytes = objects.get(url.pathname.slice(prefix.length));
    if (!bytes) return new Response(null, { status: 404 });
    return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.byteLength) } });
  };
}

const providerTranscript = (duration: number, text: string) => ({
  text,
  segments: [{ start: 0, end: Math.min(1, Math.max(0.1, duration - 0.05)), text }],
  provider: 'groq',
});

describe.skipIf(!databaseUrl)('synthetic private Studio transcription flow', () => {
  it('uploads, enqueues idempotently, processes via worker and exports SRT', async () => {
    const db = pool!;
    const sourceId = randomUUID();
    const objects = new Map<string, Uint8Array>();
    const storage = storageFixture(objects);
    const fetcher = fetchFixture(objects);
    const audio = new Blob([syntheticMp3()], { type: 'audio/mpeg' });

    // 1. Private upload: reservation, storage, read-back verification, READY.
    await expect(uploadPrivateStudioSource(
      db, storage, projectUrl, { userId: owner, role: 'admin' },
      { id: sourceId, audio, format: 'mp3', syntheticConfirmed: true },
      env, undefined, fetcher,
    )).resolves.toEqual({ id: sourceId, status: 'READY' });

    const [source] = (await db.query<{ status: string; sha256: string }>(
      'SELECT status,sha256 FROM transcription_private.studio_sources WHERE id=$1', [sourceId],
    )).rows;
    expect(source?.status).toBe('READY');

    // 2. Idempotent durable notification: a second enqueue returns the same job.
    const jobs = createTranscriptionJobs(db);
    const jobId = await jobs.enqueue({ kind: 'audio_studio', id: sourceId, sha256: source.sha256 });
    expect(await jobs.enqueue({ kind: 'audio_studio', id: sourceId, sha256: source.sha256 })).toBe(jobId);

    // 3. Autonomous worker: claimed job, service identity, real FFmpeg decode,
    // two simulated fragment transcriptions, durable reconstruction and SRT.
    vi.stubGlobal('fetch', fetcher);
    expect(await runOneServiceTranscriptionJob(
      db, undefined, env,
      {
        storage: { storage, projectUrl },
        manager: async () => ({ transcribe: async (_input, seconds) => providerTranscript(seconds, 'Trabajador sintético.') }),
      },
    )).toBe('completed');
    const [job] = (await db.query<{ status: string; provider: string; text: string }>(
      `SELECT status,provider,result->>'text' AS text FROM transcription_private.jobs WHERE id=$1`, [jobId],
    )).rows;
    expect(job).toEqual({ status: 'COMPLETED', provider: 'groq', text: 'Trabajador sintético.\nTrabajador sintético.' });
    expect(await runOneServiceTranscriptionJob(db, undefined, env, {
      storage: { storage, projectUrl },
      manager: async () => ({ transcribe: async () => providerTranscript(1, 'x') }),
    })).toBe('idle');

    // 4. Real progress and owner-bound export from batches/fragments.
    const status = await readStudioTranscriptionStatus(db, owner, sourceId, env);
    expect(status).toHaveLength(1);
    expect(status[0]).toMatchObject({ total: 2, completed: 2, canReconstruct: true });
    const result = await readStudioTranscriptionResult(db, owner, sourceId, status[0].id, env);
    expect(result.sourceId).toBe(sourceId);
    expect(result.batchId).toBe(status[0].id);
    expect(result.srt.match(/Trabajador sintético\./g)).toHaveLength(2);
    expect(result.srt).toContain('00:00:00,000 --> 00:00:01,000');
    expect(result.srt).toContain('00:05:00,000 --> 00:05:01,000');

    // 5. Isolation: another administrator sees neither progress nor SRT.
    expect(await readStudioTranscriptionStatus(db, 'other-admin', sourceId, env)).toEqual([]);
    await expect(readStudioTranscriptionResult(db, 'other-admin', sourceId, status[0].id, env))
      .rejects.toMatchObject({ code: 'transcript_not_ready' });
  }, 240_000);

  it('resumes an authenticated batch after a refused authorization', async () => {
    const db = pool!;
    const sourceId = randomUUID();
    const objects = new Map<string, Uint8Array>();
    const storage = storageFixture(objects);
    const fetcher = fetchFixture(objects);
    const audio = new Blob([syntheticMp3()], { type: 'audio/mpeg' });
    await uploadPrivateStudioSource(
      db, storage, projectUrl, { userId: owner, role: 'admin' },
      { id: sourceId, audio, format: 'mp3', syntheticConfirmed: true },
      env, undefined, fetcher,
    );
    const [source] = (await db.query<{ sha256: string }>(
      'SELECT sha256 FROM transcription_private.studio_sources WHERE id=$1', [sourceId],
    )).rows;

    let deny = false;
    let fragmentCalls = 0;
    const deps = {
      ledger: createFragmentLedger(db),
      load: async () => ({ audio, format: 'mp3' as const, sha256: source.sha256 }),
      authorize: async () => {
        if (deny) return false;
        const result = await db.query(
          `SELECT 1 FROM transcription_private.studio_sources
           WHERE id=$1 AND owner_id=$2 AND status='READY' AND synthetic_confirmed
             AND expires_at>statement_timestamp() AND sha256=$3`,
          [sourceId, owner, source.sha256],
        );
        return result.rowCount === 1;
      },
      manager: async () => ({
        transcribe: async (_input: { audio: Blob; filename: string; language?: string }, seconds: number) => {
          fragmentCalls += 1;
          return providerTranscript(seconds, `Fragmento ${fragmentCalls}.`);
        },
      }),
      decode: withDecodedTranscriptionAudio,
    };
    const outcomes: string[] = [];
    for (const authorization of [true, false, true, true]) {
      deny = !authorization;
      const outcome = await processStudioFragment(
        deps, { userId: owner, role: 'admin' }, sourceId, 'auto', env,
      );
      outcomes.push(outcome.status);
    }
    expect(outcomes).toEqual(['completed', 'blocked', 'completed', 'idle']);
    expect(fragmentCalls).toBe(2);

    const status = await readStudioTranscriptionStatus(db, owner, sourceId, env);
    expect(status[0]).toMatchObject({ total: 2, completed: 2, canReconstruct: true });
    const result = await readStudioTranscriptionResult(db, owner, sourceId, status[0].id, env);
    expect(result.srt).toContain('Fragmento 1.');
    expect(result.srt).toContain('Fragmento 2.');
  }, 240_000);

  it('serializes concurrent service jobs without blocking the second worker', async () => {
    const db = pool!;
    const objects = new Map<string, Uint8Array>();
    const storage = storageFixture(objects);
    const fetcher = fetchFixture(objects);
    const audio = new Blob([syntheticMp3(1)], { type: 'audio/mpeg' });
    vi.stubGlobal('fetch', fetcher);

    // Earlier cases leave deliberately unconsumed jobs in this disposable DB;
    // retire them so claim order is deterministic for this case.
    await db.query(
      `UPDATE transcription_private.jobs SET status='CANCELLED', lease_token=NULL, lease_until=NULL
       WHERE status IN ('PENDING','WAITING_QUOTA')`,
    );
    // Only the first job exists when the first worker starts, so claim order
    // is deterministic even though both jobs use the same synthetic bytes.
    const firstSource = randomUUID();
    await uploadPrivateStudioSource(
      db, storage, projectUrl, { userId: owner, role: 'admin' },
      { id: firstSource, audio, format: 'mp3', syntheticConfirmed: true },
      env, undefined, fetcher,
    );

    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const dispatchStarted = new Promise<void>(resolve => { started = resolve; });
    let calls = 0;
    const deps = {
      storage: { storage, projectUrl },
      manager: async () => ({
        transcribe: async (_input: { audio: Blob; filename: string; language?: string }, seconds: number) => {
          calls += 1;
          if (calls === 1) {
            started();
            await gate;
          }
          return providerTranscript(seconds, `Concurrente ${calls}.`);
        },
      }),
    };

    const first = runOneServiceTranscriptionJob(db, undefined, env, deps);
    await dispatchStarted;

    const secondSource = randomUUID();
    await uploadPrivateStudioSource(
      db, storage, projectUrl, { userId: owner, role: 'admin' },
      { id: secondSource, audio, format: 'mp3', syntheticConfirmed: true },
      env, undefined, fetcher,
    );
    const second = runOneServiceTranscriptionJob(db, undefined, env, deps);
    const [queued] = (await db.query<{ status: string }>(
      'SELECT status FROM transcription_private.jobs WHERE source_id=$1', [secondSource],
    )).rows;
    expect(queued.status).toBe('PENDING');

    release();
    expect(await Promise.all([first, second])).toEqual(['completed', 'completed']);
    expect(calls).toBe(2);

    for (const [index, sourceId] of [firstSource, secondSource].entries()) {
      const status = await readStudioTranscriptionStatus(db, owner, sourceId, env);
      expect(status[0]).toMatchObject({ total: 1, completed: 1, canReconstruct: true });
      const result = await readStudioTranscriptionResult(db, owner, sourceId, status[0].id, env);
      expect(result.srt).toContain(`Concurrente ${index + 1}.`);
    }
  }, 240_000);

  it('reviews a completed synthetic batch with a simulated provider and owner binding', async () => {
    const db = pool!;
    const objects = new Map<string, Uint8Array>();
    const storage = storageFixture(objects);
    const fetcher = fetchFixture(objects);
    vi.stubGlobal('fetch', fetcher);
    await db.query(
      `UPDATE transcription_private.jobs SET status='CANCELLED', lease_token=NULL, lease_until=NULL
       WHERE status IN ('PENDING','WAITING_QUOTA')`,
    );
    const sourceId = randomUUID();
    const audio = new Blob([syntheticMp3(1)], { type: 'audio/mpeg' });
    await uploadPrivateStudioSource(
      db, storage, projectUrl, { userId: owner, role: 'admin' },
      { id: sourceId, audio, format: 'mp3', syntheticConfirmed: true },
      env, undefined, fetcher,
    );
    const spoken = 'Texto sintético para revisar.';
    expect(await runOneServiceTranscriptionJob(db, undefined, env, {
      storage: { storage, projectUrl },
      manager: async () => ({ transcribe: async (_input, seconds) => providerTranscript(seconds, spoken) }),
    })).toBe('completed');

    const status = await readStudioTranscriptionStatus(db, owner, sourceId, env);
    expect(status[0]).toMatchObject({ total: 1, completed: 1, canReconstruct: true });
    const textEnv = { ...env, TRANSCRIPTION_TEXT_ENABLED: 'true' };
    const review = vi.fn(async (original: string) => ({
      original,
      suggestions: [{ excerpt: 'sintético', suggestion: 'sintético,', reason: 'Puntuación' }],
      model: 'openai/gpt-oss-20b' as const,
    }));

    const reviewed = await reviewStudioTranscription(
      db, { review }, owner, sourceId, status[0].id, textEnv,
    );
    expect(review).toHaveBeenCalledTimes(1);
    expect(review).toHaveBeenCalledWith(spoken);
    expect(reviewed).toMatchObject({
      sourceId,
      batchId: status[0].id,
      model: 'openai/gpt-oss-20b',
      reviewedChars: spoken.length,
    });
    expect(reviewed.suggestions).toEqual([{ excerpt: 'sintético', suggestion: 'sintético,', reason: 'Puntuación' }]);

    // Another administrator never receives the owner's text for review.
    await expect(reviewStudioTranscription(db, { review }, 'other-admin', sourceId, status[0].id, textEnv))
      .rejects.toMatchObject({ code: 'transcript_not_ready' });
    expect(review).toHaveBeenCalledTimes(1);
    await expect(reviewStudioTranscription(
      db, { review }, owner, sourceId, null, { ...textEnv, TRANSCRIPTION_TEXT_ENABLED: 'false' },
    )).rejects.toMatchObject({ code: 'text_review_disabled' });
    expect(review).toHaveBeenCalledTimes(1);
  }, 240_000);

  it('fails closed without flags and never writes when the source is missing', async () => {
    const db = pool!;
    const sourceId = randomUUID();
    await expect(readStudioTranscriptionResult(db, owner, sourceId, null, { ...env, TRANSCRIPTION_ENABLED: 'false' }))
      .rejects.toMatchObject({ code: 'transcription_result_disabled' });
    await expect(readStudioTranscriptionStatus(db, owner, sourceId, { ...env, TRANSCRIPTION_STORAGE_MAINTENANCE: 'true' }))
      .rejects.toMatchObject({ code: 'transcription_status_disabled' });
    await expect(readStudioTranscriptionResult(db, owner, sourceId, null, env))
      .rejects.toMatchObject({ code: 'transcript_not_ready' });
  });
});
