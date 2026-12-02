import 'server-only';
import type { Pool } from 'pg';
import { createTranscriptionJobs } from './jobs';
import { getRuntimeTranscriptionManager } from './runtime';
import type { createTranscriptionManager } from './manager';
import { TranscriptionError } from './groq';
import { createFragmentLedger } from './fragment-ledger';
import { fragmentProcessingEnabled, processStudioFragment } from './fragment-processor';
import { withDecodedTranscriptionAudio } from './local-decoder';
import { createStudioSourceStorage } from './private-source';
import { loadServiceStudioSource, verifyServiceStudioSource } from './service-source';

type Manager = Pick<ReturnType<typeof createTranscriptionManager>, 'transcribe'>;
type Storage = Parameters<typeof loadServiceStudioSource>[1];
type Env = Record<string, string | undefined>;
type Dependencies = {
  manager?: () => Promise<Manager>;
  storage?: { storage: Storage; projectUrl: string };
};
type Outcome = 'disabled' | 'idle' | 'completed' | 'deferred' | 'review_required' | 'failed' | 'lease_lost';
type Jobs = ReturnType<typeof createTranscriptionJobs>;
type ClaimedJob = NonNullable<Awaited<ReturnType<Jobs['claim']>>>;
type FragmentDeps = Parameters<typeof processStudioFragment>[0];
const MAX_FRAGMENTS = 240;

// processStudioFragment and the PCM decoder are single-flight by design. A
// second job must wait its turn instead of being poisoned by the shared guard;
// no work is claimed or dispatched until this worker owns the turn.
let serviceQueue: Promise<unknown> = Promise.resolve();
function runExclusive<T>(work: () => Promise<T>): Promise<T> {
  const result = serviceQueue.then(work, work);
  serviceQueue = result.then(() => undefined, () => undefined);
  return result;
}

export function serviceWorkerEnabled(env: Env = process.env): boolean {
  return [
    'TRANSCRIPTION_ENABLED', 'TRANSCRIPTION_WORKER_ENABLED', 'TRANSCRIPTION_FREE_ONLY',
    'TRANSCRIPTION_PRIVATE_SOURCE_ENABLED', 'TRANSCRIPTION_STORAGE_APPROVED',
    'TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED',
    'GROQ_FREE_TIER_CONFIRMED', 'GROQ_EXTERNAL_AUDIO_APPROVED',
  ].every(key => env[key] === 'true') && env.TRANSCRIPTION_STORAGE_MAINTENANCE !== 'true';
}

// The job is only a durable trigger. Once claimed, the canonical fragment
// ledger owns progress, resumption and reconstruction; the job records the
// final outcome. No user session, server action or cookie participates: only
// the dedicated scheduler route may invoke one job per authenticated request.
async function processStudioJob(
  db: Pick<Pool, 'query' | 'connect'>,
  job: ClaimedJob,
  signal: AbortSignal | undefined,
  env: Env,
  deps: Dependencies,
  manager: Manager,
): Promise<Outcome> {
  const jobs = createTranscriptionJobs(db);
  const configured = deps.storage ?? createStudioSourceStorage(signal, env);
  let loaded;
  try {
    loaded = await loadServiceStudioSource(
      db, configured.storage, configured.projectUrl, job, env, signal,
    );
  } catch {
    return await jobs.fail(job) ? 'failed' : 'lease_lost';
  }
  // Commit PROCESSING before any provider call. An ambiguous crash later is
  // never retried blindly; the ledger keeps each fragment's own outcome.
  if (!await jobs.beginDispatch(job)) return 'lease_lost';

  const ledger = createFragmentLedger(db);
  const source = { audio: loaded.audio, format: loaded.format, sha256: loaded.sha256 };
  const serviceActor = { userId: `service:${job.id}`, role: 'service' as const };
  const fragmentDeps: FragmentDeps = {
    ledger,
    load: async () => source,
    authorize: async () => verifyServiceStudioSource(db, job, env, signal),
    manager: async () => manager,
    decode: withDecodedTranscriptionAudio,
  };

  let batchId: string | null = null;
  const startedAt = Date.now();
  const TIME_BUDGET_MS = 210_000;
  try {
    for (let index = 0; index < MAX_FRAGMENTS; index += 1) {
      if (signal?.aborted) throw new TranscriptionError('service_worker_cancelled');
      if (index > 0) {
        if (Date.now() - startedAt > TIME_BUDGET_MS) {
          return (await jobs.deferContinuation?.(job)) ? 'deferred' : 'lease_lost';
        }
        if (jobs.renewLease && !(await jobs.renewLease(job))) return 'lease_lost';
      }
      const outcome = await processStudioFragment(fragmentDeps, serviceActor, job.source_id, 'auto', env, signal);
      if ('batchId' in outcome) batchId = outcome.batchId;
      if (outcome.status === 'completed') continue;
      if (outcome.status === 'idle') {
        if (!batchId) throw new TranscriptionError('service_batch_missing');
        const transcript = await ledger.reconstruct(batchId);
        if (!transcript) throw new TranscriptionError('service_batch_incomplete');
        const complete = await jobs.complete(job, {
          text: transcript.text, segments: transcript.segments, provider: 'groq',
        });
        return complete ? 'completed' : 'lease_lost';
      }
      if (outcome.status === 'deferred') {
        return await jobs.deferLocalQuota(job) ? 'deferred' : 'lease_lost';
      }
      // disabled/blocked/review_required/lease_lost: uncertain or refused work
      // must never be silently resent.
      return await jobs.fail(job) ? 'review_required' : 'lease_lost';
    }
    throw new TranscriptionError('service_fragment_limit');
  } catch {
    return await jobs.fail(job) ? 'review_required' : 'lease_lost';
  }
}

// Internal library contract: the dedicated scheduler route invokes at most one
// already-authorized job per authenticated request. No server action, cookie or
// autonomous in-process loop; callers must supply the database and signal.
export async function runOneServiceTranscriptionJob(
  db: Pick<Pool, 'query' | 'connect'>,
  signal?: AbortSignal,
  env: Env = process.env,
  deps: Dependencies = {},
): Promise<Outcome> {
  if (!serviceWorkerEnabled(env) || !fragmentProcessingEnabled(env)) return 'disabled';
  // Own the turn before claiming: a queued job must not hold a lease while it
  // waits, and no second worker can collide with the shared fragment guard.
  return runExclusive(async () => {
    // A request that was already cancelled must not claim a job it will never
    // process. Do this before recoverExpired/claim so no lease is taken.
    if (signal?.aborted) return 'idle' as const;
    const jobs = createTranscriptionJobs(db);
    await jobs.recoverExpired();
    const job = await jobs.claim();
    if (!job) return 'idle' as const;
    if (job.source_kind !== 'audio_studio') return await jobs.fail(job) ? 'failed' as const : 'lease_lost' as const;

    const resolveManager = deps.manager ?? (async () => getRuntimeTranscriptionManager());
    // Resolve credentials only when an approved manager is actually needed.
    const manager: Manager = {
      transcribe: async (...args: Parameters<Manager['transcribe']>) => {
        const runtime = await resolveManager();
        return runtime.transcribe(...args);
      },
    };
    return processStudioJob(db, job, signal, env, deps, manager);
  });
}
