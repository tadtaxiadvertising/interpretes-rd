// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  recoverExpired: vi.fn(),
  claim: vi.fn(),
  fail: vi.fn(),
  beginDispatch: vi.fn(),
  complete: vi.fn(),
  deferLocalQuota: vi.fn(),
  load: vi.fn(),
  verify: vi.fn(),
  fragmentEnabled: true,
  processFragment: vi.fn(),
  createLedger: vi.fn(),
  reconstruct: vi.fn(),
  createStorage: vi.fn(),
  getManager: vi.fn(),
  transcribe: vi.fn(),
  decode: vi.fn(),
}));

vi.mock('./jobs', () => ({
  createTranscriptionJobs: () => ({
    recoverExpired: m.recoverExpired, claim: m.claim, fail: m.fail,
    beginDispatch: m.beginDispatch, complete: m.complete, deferLocalQuota: m.deferLocalQuota,
  }),
}));
vi.mock('./service-source', () => ({
  loadServiceStudioSource: m.load, verifyServiceStudioSource: m.verify,
}));
vi.mock('./fragment-processor', () => ({
  fragmentProcessingEnabled: () => m.fragmentEnabled,
  processStudioFragment: m.processFragment,
}));
vi.mock('./fragment-ledger', () => ({ createFragmentLedger: m.createLedger }));
vi.mock('./local-decoder', () => ({ withDecodedTranscriptionAudio: m.decode }));
vi.mock('./private-source', () => ({ createStudioSourceStorage: m.createStorage }));
vi.mock('./runtime', () => ({ getRuntimeTranscriptionManager: m.getManager }));

import { runOneServiceTranscriptionJob, serviceWorkerEnabled } from './service-worker';

const env = {
  TRANSCRIPTION_ENABLED: 'true',
  TRANSCRIPTION_WORKER_ENABLED: 'true',
  TRANSCRIPTION_FREE_ONLY: 'true',
  TRANSCRIPTION_PRIVATE_SOURCE_ENABLED: 'true',
  TRANSCRIPTION_STORAGE_APPROVED: 'true',
  TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED: 'true',
  GROQ_FREE_TIER_CONFIRMED: 'true',
  GROQ_EXTERNAL_AUDIO_APPROVED: 'true',
};
const db = { query: vi.fn(), connect: vi.fn() } as never;
const job = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  token: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  source_kind: 'audio_studio',
  source_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  source_sha256: 'd'.repeat(64),
  attempts: 1,
};
const batchId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const transcript = { text: 'sintético', segments: [{ start: 0, end: 1, text: 'sintético' }] };

describe('service-owned transcription worker contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.fragmentEnabled = true;
    m.recoverExpired.mockResolvedValue(0);
    m.claim.mockResolvedValue(job);
    m.fail.mockResolvedValue(true);
    m.beginDispatch.mockResolvedValue(true);
    m.complete.mockResolvedValue(true);
    m.deferLocalQuota.mockResolvedValue(true);
    m.load.mockResolvedValue({ audio: new Blob(['audio']), format: 'mp3', sha256: job.source_sha256 });
    m.verify.mockResolvedValue(true);
    m.reconstruct.mockResolvedValue(transcript);
    m.createLedger.mockReturnValue({ reconstruct: m.reconstruct });
    m.createStorage.mockReturnValue({ storage: {}, projectUrl: 'https://project.example.test' });
    m.getManager.mockResolvedValue({ transcribe: m.transcribe });
    m.decode.mockResolvedValue(undefined);
    m.processFragment.mockResolvedValueOnce({ status: 'completed', batchId })
      .mockResolvedValueOnce({ status: 'idle', batchId });
  });

  it('enables only with every free-tier and private-storage approval', () => {
    expect(serviceWorkerEnabled(env)).toBe(true);
    for (const key of Object.keys(env)) {
      expect(serviceWorkerEnabled({ ...env, [key]: 'false' })).toBe(false);
    }
    expect(serviceWorkerEnabled({ ...env, TRANSCRIPTION_STORAGE_MAINTENANCE: 'true' })).toBe(false);
  });

  it('does not claim or resolve credentials when disabled', async () => {
    for (const flags of [
      { ...env, TRANSCRIPTION_WORKER_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED: 'false' },
    ]) {
      expect(await runOneServiceTranscriptionJob(db, undefined, flags)).toBe('disabled');
    }
    expect(m.claim).not.toHaveBeenCalled();
    expect(m.recoverExpired).not.toHaveBeenCalled();
    expect(m.getManager).not.toHaveBeenCalled();
    expect(m.createStorage).not.toHaveBeenCalled();
  });

  it('does not claim when the caller is already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await runOneServiceTranscriptionJob(db, controller.signal, env)).toBe('idle');
    expect(m.recoverExpired).not.toHaveBeenCalled();
    expect(m.claim).not.toHaveBeenCalled();
    expect(m.getManager).not.toHaveBeenCalled();
  });

  it('drains fragments with service identity and completes the claimed job', async () => {
    expect(await runOneServiceTranscriptionJob(db, undefined, env, {
      manager: m.getManager,
      storage: { storage: {} as never, projectUrl: 'https://project.example.test' },
    })).toBe('completed');
    expect(m.recoverExpired).toHaveBeenCalledOnce();
    expect(m.claim).toHaveBeenCalledOnce();
    expect(m.load).toHaveBeenCalledWith(db, {}, 'https://project.example.test', job, env, undefined);
    expect(m.beginDispatch).toHaveBeenCalledWith(job);
    expect(m.processFragment).toHaveBeenCalledTimes(2);
    const [deps, actor, id, language] = m.processFragment.mock.calls[0];
    expect(actor).toEqual({ userId: `service:${job.id}`, role: 'service' });
    expect(id).toBe(job.source_id);
    expect(language).toBe('auto');
    expect(await deps.authorize()).toBe(true);
    expect(m.verify).toHaveBeenCalledWith(db, job, env, undefined);
    expect(deps.decode).toBe(m.decode);
    expect(m.createStorage).not.toHaveBeenCalled();
    expect(m.reconstruct).toHaveBeenCalledWith(batchId);
    expect(m.complete).toHaveBeenCalledWith(job, { ...transcript, provider: 'groq' });
  });

  it('resolves the runtime manager lazily only when a dispatch occurs', async () => {
    m.processFragment.mockReset().mockImplementationOnce(async (deps: {
      manager: () => Promise<{ transcribe: () => Promise<unknown> }>;
    }) => {
      const runtime = await deps.manager();
      await runtime.transcribe();
      return { status: 'completed', batchId };
    }).mockResolvedValueOnce({ status: 'idle', batchId });
    expect(await runOneServiceTranscriptionJob(db, undefined, env)).toBe('completed');
    expect(m.getManager).toHaveBeenCalledOnce();
    expect(m.transcribe).toHaveBeenCalledOnce();
  });

  it('maps quota deferral and uncertain outcomes without resending', async () => {
    m.processFragment.mockReset().mockResolvedValueOnce({ status: 'deferred', batchId });
    expect(await runOneServiceTranscriptionJob(db, undefined, env, { manager: m.getManager })).toBe('deferred');
    expect(m.deferLocalQuota).toHaveBeenCalledWith(job);
    expect(m.complete).not.toHaveBeenCalled();

    m.processFragment.mockReset().mockResolvedValueOnce({ status: 'review_required', batchId });
    expect(await runOneServiceTranscriptionJob(db, undefined, env, { manager: m.getManager })).toBe('review_required');
    expect(m.fail).toHaveBeenCalledWith(job);
    expect(m.deferLocalQuota).toHaveBeenCalledOnce();
  });

  it('fails closed when the source cannot be loaded before dispatch', async () => {
    m.load.mockRejectedValueOnce(new Error('storage fixture'));
    expect(await runOneServiceTranscriptionJob(db, undefined, env, { manager: m.getManager })).toBe('failed');
    expect(m.fail).toHaveBeenCalledWith(job);
    expect(m.beginDispatch).not.toHaveBeenCalled();
    expect(m.processFragment).not.toHaveBeenCalled();
  });

  it('refuses a job that is not an authorized Studio source', async () => {
    const other = { ...job, source_kind: 'roleplay_response' };
    m.claim.mockResolvedValueOnce(other);
    expect(await runOneServiceTranscriptionJob(db, undefined, env, { manager: m.getManager })).toBe('failed');
    expect(m.fail).toHaveBeenCalledWith(other);
    expect(m.load).not.toHaveBeenCalled();
    expect(m.processFragment).not.toHaveBeenCalled();
  });

  it('serializes concurrent jobs so the second one is not claimed during a dispatch', async () => {
    const secondJob = {
      ...job,
      id: '11111111-1111-4111-8111-111111111111',
      token: '22222222-2222-4222-8222-222222222222',
      source_id: '33333333-3333-4333-8333-333333333333',
    };
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const dispatchStarted = new Promise<void>(resolve => { started = resolve; });
    m.claim.mockReset().mockResolvedValueOnce(job).mockResolvedValueOnce(secondJob);
    m.processFragment.mockReset()
      .mockImplementationOnce(async () => {
        started();
        await gate;
        return { status: 'idle', batchId };
      })
      .mockResolvedValueOnce({ status: 'idle', batchId });

    const first = runOneServiceTranscriptionJob(db, undefined, env, { manager: m.getManager });
    await dispatchStarted;
    const second = runOneServiceTranscriptionJob(db, undefined, env, { manager: m.getManager });
    expect(m.claim).toHaveBeenCalledTimes(1);
    release();

    expect(await Promise.all([first, second])).toEqual(['completed', 'completed']);
    expect(m.claim).toHaveBeenCalledTimes(2);
    expect(m.complete).toHaveBeenCalledWith(job, { ...transcript, provider: 'groq' });
    expect(m.complete).toHaveBeenCalledWith(secondJob, { ...transcript, provider: 'groq' });
    expect(m.fail).not.toHaveBeenCalled();
  });
});
