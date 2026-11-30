import 'server-only';
import { createHash } from 'node:crypto';
import type { createTranscriptionJobs } from './jobs';
import type { createTranscriptionManager } from './manager';
import { TranscriptionError, type TranscriptionInput } from './groq';

type Jobs = ReturnType<typeof createTranscriptionJobs>;
type Manager = ReturnType<typeof createTranscriptionManager>;
type ClaimedJob = NonNullable<Awaited<ReturnType<Jobs['claim']>>>;
type LoadedAudio = TranscriptionInput & { audioSeconds: number };

// Loader must reauthorize the stored source, fetch it from private storage,
// and determine duration by inspecting media server-side. No user URLs.
export async function processOneTranscriptionJob(
  jobs: Jobs, manager: Pick<Manager,'transcribe'>,
  loadAudio: (job: ClaimedJob) => Promise<LoadedAudio>,
  env: Record<string,string | undefined> = process.env,
): Promise<'disabled' | 'idle' | 'completed' | 'deferred' | 'review_required' | 'failed' | 'lease_lost'> {
  if (env.TRANSCRIPTION_ENABLED !== 'true' || env.TRANSCRIPTION_WORKER_ENABLED !== 'true' ||
      env.TRANSCRIPTION_FREE_ONLY !== 'true') return 'disabled';
  await jobs.recoverExpired();
  const job = await jobs.claim();
  if (!job) return 'idle';
  let dispatched = false;
  try {
    const loaded = await loadAudio(job);
    if (!loaded.audio.size || loaded.audio.size > 25_000_000 ||
        !Number.isFinite(loaded.audioSeconds) || loaded.audioSeconds <= 0) throw new TranscriptionError('invalid_audio');
    const hash = createHash('sha256').update(Buffer.from(await loaded.audio.arrayBuffer())).digest('hex');
    if (hash !== job.source_sha256) throw new TranscriptionError('source_revision_changed');
    if (!await jobs.beginDispatch(job)) return 'lease_lost';
    dispatched = true;
    const result = await manager.transcribe({audio:loaded.audio,filename:loaded.filename,language:loaded.language},loaded.audioSeconds);
    return await jobs.complete(job,result) ? 'completed' : 'lease_lost';
  } catch (error) {
    if (dispatched && error instanceof TranscriptionError && error.code === 'all_local_quotas_exhausted') {
      return await jobs.deferLocalQuota(job) ? 'deferred' : 'lease_lost';
    }
    return await jobs.fail(job) ? (dispatched ? 'review_required' : 'failed') : 'lease_lost';
  }
}
