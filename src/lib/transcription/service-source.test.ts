// @vitest-environment node
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadServiceStudioSource, verifyServiceStudioSource } from './service-source';
import {
  STUDIO_SOURCE_MAX_BYTES,
  STUDIO_SOURCE_MIME,
  STUDIO_TRANSCRIPTION_BUCKET,
  studioSourcePath,
} from './private-source';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const jobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const token = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const bytes = new Uint8Array([1, 2, 3, 4]);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const origin = 'https://project.example.test';
const job = { id: jobId, token, source_kind: 'audio_studio', source_id: id, source_sha256: sha256, attempts: 1 };
const row = { id, format: 'mp3', byte_count: bytes.length, sha256 };
const env = {
  TRANSCRIPTION_ENABLED: 'true',
  TRANSCRIPTION_WORKER_ENABLED: 'true',
  TRANSCRIPTION_PRIVATE_SOURCE_ENABLED: 'true',
  TRANSCRIPTION_STORAGE_APPROVED: 'true',
};
const signedUrl = `${origin}/storage/v1/object/sign/${STUDIO_TRANSCRIPTION_BUCKET}/${studioSourcePath(row as never)}?token=fixture`;

function setup() {
  const query = vi.fn()
    .mockResolvedValueOnce({ rows: [row], rowCount: 1 })
    .mockResolvedValueOnce({ rows: [row], rowCount: 1 });
  const db = { query } as never;
  const storage = {
    getBucket: vi.fn().mockResolvedValue({
      data: {
        id: STUDIO_TRANSCRIPTION_BUCKET, name: STUDIO_TRANSCRIPTION_BUCKET, public: false,
        file_size_limit: STUDIO_SOURCE_MAX_BYTES,
        allowed_mime_types: [...new Set(Object.values(STUDIO_SOURCE_MIME))],
      },
      error: null,
    }),
    from: vi.fn(() => ({ createSignedUrl: vi.fn().mockResolvedValue({ data: { signedUrl }, error: null }) })),
  };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(bytes, {
    status: 200, headers: { 'content-length': String(bytes.length) },
  }));
  return { db, query, storage, fetcher };
}

describe('service-owned Studio source loader', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads a claimed, unexpired source twice without exposing the signed URL', async () => {
    const s = setup();
    const loaded = await loadServiceStudioSource(s.db, s.storage, origin, job, env, undefined, s.fetcher);
    expect(loaded.format).toBe('mp3');
    expect(loaded.sha256).toBe(sha256);
    expect(await loaded.audio.arrayBuffer()).toEqual(bytes.buffer);
    expect(JSON.stringify(loaded)).not.toContain(signedUrl);
    expect(s.query).toHaveBeenCalledTimes(2);
    const [sql, params] = s.query.mock.calls[0];
    expect(sql).toContain("j.status IN ('PREPARING','PROCESSING')");
    expect(sql).toContain("s.status='READY'");
    expect(sql).toContain('s.synthetic_confirmed');
    expect(sql).toContain('s.expires_at>statement_timestamp()');
    expect(params).toEqual([jobId, token]);
    expect(s.fetcher.mock.calls[0][1]).toMatchObject({ redirect: 'error', cache: 'no-store' });
  });

  it('fails closed on flags or maintenance before database access', async () => {
    const s = setup();
    for (const flags of [
      { ...env, TRANSCRIPTION_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_WORKER_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_PRIVATE_SOURCE_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_STORAGE_APPROVED: 'false' },
      { ...env, TRANSCRIPTION_STORAGE_MAINTENANCE: 'true' },
    ]) {
      await expect(loadServiceStudioSource(s.db, s.storage, origin, job, flags, undefined, s.fetcher))
        .rejects.toMatchObject({ code: 'service_source_blocked' });
    }
    expect(s.query).not.toHaveBeenCalled();
  });

  it('rejects unclaimed or malformed jobs before storage access', async () => {
    const s = setup();
    for (const bad of [
      { ...job, source_kind: 'roleplay_response' },
      { ...job, token: '../invalid' },
      { ...job, source_sha256: 'not-a-digest' },
    ]) {
      await expect(loadServiceStudioSource(s.db, s.storage, origin, bad, env, undefined, s.fetcher))
        .rejects.toMatchObject({ code: 'invalid_service_job' });
    }
    s.query.mockReset().mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(loadServiceStudioSource(s.db, s.storage, origin, job, env, undefined, s.fetcher))
      .rejects.toMatchObject({ code: 'service_source_unavailable' });
    expect(s.storage.getBucket).not.toHaveBeenCalled();
  });

  it('rejects altered bytes before reauthorizing dispatch', async () => {
    const s = setup();
    s.fetcher.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3, 5]), {
      status: 200, headers: { 'content-length': '4' },
    }));
    await expect(loadServiceStudioSource(s.db, s.storage, origin, job, env, undefined, s.fetcher))
      .rejects.toMatchObject({ code: 'service_source_unavailable' });
    expect(s.query).toHaveBeenCalledTimes(1);
  });

  it('requires an active lease after storage I/O', async () => {
    const s = setup();
    s.query.mockReset().mockResolvedValueOnce({ rows: [row], rowCount: 1 }).mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(loadServiceStudioSource(s.db, s.storage, origin, job, env, undefined, s.fetcher))
      .rejects.toMatchObject({ code: 'service_source_unavailable' });
  });

  it('rejects mismatched content-length and foreign signed URLs', async () => {
    const s = setup();
    s.fetcher.mockResolvedValueOnce(new Response(bytes, {
      status: 200, headers: { 'content-length': String(bytes.length + 1) },
    }));
    await expect(loadServiceStudioSource(s.db, s.storage, origin, job, env, undefined, s.fetcher))
      .rejects.toMatchObject({ code: 'service_source_unavailable' });
    const t = setup();
    t.storage.from.mockReturnValue({
      createSignedUrl: vi.fn().mockResolvedValue({ data: { signedUrl: 'https://other.example.test/leak?token=x' }, error: null }),
    });
    await expect(loadServiceStudioSource(t.db, t.storage, origin, job, env, undefined, t.fetcher))
      .rejects.toMatchObject({ code: 'service_source_unavailable' });
    expect(t.fetcher).not.toHaveBeenCalled();
  });
});

describe('service-owned fragment reauthorization', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rechecks the claimed lease and immutable source revision', async () => {
    const s = setup();
    expect(await verifyServiceStudioSource(s.db, job, env)).toBe(true);
    expect(s.query).toHaveBeenCalledWith(expect.stringContaining("j.lease_token=$2"), [jobId, token]);
    expect(s.fetcher).not.toHaveBeenCalled();
  });

  it('refuses revoked sources, stale leases, malformed jobs and aborted work', async () => {
    const revoked = setup();
    revoked.query.mockReset().mockResolvedValueOnce({ rows: [], rowCount: 0 });
    expect(await verifyServiceStudioSource(revoked.db, job, env)).toBe(false);

    const shifted = setup();
    shifted.query.mockReset().mockResolvedValueOnce({ rows: [{ ...row, sha256: 'f'.repeat(64) }], rowCount: 1 });
    expect(await verifyServiceStudioSource(shifted.db, job, env)).toBe(false);

    const bad = setup();
    for (const flags of [
      { ...env, TRANSCRIPTION_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_STORAGE_MAINTENANCE: 'true' },
    ]) {
      expect(await verifyServiceStudioSource(bad.db, job, flags)).toBe(false);
    }
    expect(await verifyServiceStudioSource(bad.db, { ...job, source_kind: 'roleplay_response' }, env)).toBe(false);
    expect(await verifyServiceStudioSource(bad.db, job, env, AbortSignal.abort())).toBe(false);
    expect(bad.query).not.toHaveBeenCalled();
  });
});
