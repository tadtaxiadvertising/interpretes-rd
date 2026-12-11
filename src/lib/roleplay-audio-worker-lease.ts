import type { Prisma, PrismaClient } from '@prisma/client';
import { safeRoleplayAudioJobError } from './roleplay-audio-worker-errors';

export interface RoleplayAudioLeaseJob {
  id: string;
  scenarioId: string;
  sourceAudioPath: string;
}

interface LeaseGuardCallbacks {
  renewOwnedLease: () => Promise<boolean>;
  markResponseProcessing: () => Promise<number>;
}

/**
 * Guard the response state transition with the queue lease in the same
 * database transaction. A stale worker must never downgrade a READY response.
 */
export async function markResponseProcessingIfLeaseOwned(
  callbacks: LeaseGuardCallbacks,
): Promise<boolean> {
  const ownsLease = await callbacks.renewOwnedLease();
  if (!ownsLease) return false;

  const updatedResponses = await callbacks.markResponseProcessing();
  if (updatedResponses !== 1) {
    throw new Error('The source response no longer exists for this conversion job');
  }

  return true;
}

export interface ClaimedAudioJob {
  id: string;
  sessionId: string;
  scenarioId: string;
  sourceAudioPath: string;
  attempts: number;
  maxAttempts: number;
}

/** Claim exactly one available job, fencing concurrent writers with SKIP LOCKED. */
export async function claimRoleplayAudioJob(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  workerId: string,
  staleLockMinutes: number,
): Promise<ClaimedAudioJob | null> {
  const jobs = await db.$queryRaw<ClaimedAudioJob[]>`
    WITH candidate AS (
      SELECT id
      FROM public.roleplay_audio_jobs
      WHERE attempts < max_attempts
        AND (
          (status = 'PENDING' AND available_at <= NOW())
          OR (
            status = 'PROCESSING'
            AND locked_at IS NOT NULL
            AND locked_at < NOW() - (${staleLockMinutes} * INTERVAL '1 minute')
          )
        )
      ORDER BY available_at ASC, created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    UPDATE public.roleplay_audio_jobs AS job
    SET status = 'PROCESSING',
        attempts = job.attempts + 1,
        locked_at = NOW(),
        locked_by = ${workerId},
        updated_at = NOW()
    FROM candidate
    WHERE job.id = candidate.id
    RETURNING
      job.id,
      job.session_id AS "sessionId",
      job.scenario_id AS "scenarioId",
      job.source_audio_path AS "sourceAudioPath",
      job.attempts,
      job.max_attempts AS "maxAttempts"
  `;

  return jobs[0] ?? null;
}

/** The caller must run this within a transaction; an absent response rolls back the job update. */
export async function completeRoleplayAudioJobIfLeaseOwned(
  tx: Pick<Prisma.TransactionClient, 'roleplayAudioJob' | 'roleplayResponse'>,
  job: RoleplayAudioLeaseJob,
  workerId: string,
  processedAudioPath: string,
): Promise<boolean> {
  const completed = await tx.roleplayAudioJob.updateMany({
    where: { id: job.id, status: 'PROCESSING', lockedBy: workerId },
    data: {
      status: 'COMPLETED',
      completedAt: new Date(),
      lockedAt: null,
      lockedBy: null,
      lastError: null,
    },
  });
  if (completed.count !== 1) return false;

  const response = await tx.roleplayResponse.updateMany({
    where: { scenarioId: job.scenarioId, sourceAudioPath: job.sourceAudioPath },
    data: {
      processedAudioPath,
      audioStatus: 'READY',
      processingError: null,
    },
  });
  if (response.count !== 1) {
    throw new Error('The source response disappeared before conversion could be committed');
  }
  return true;
}

/**
 * Bound only the periodic heartbeat transaction, not the shared pool or
 * unrelated requests. SET LOCAL is scoped to this transaction (including
 * on rollback). A timeout/error is intentionally propagated to the heartbeat
 * drain; do not infer that ownership is still valid after an uncertain result.
 */
export async function renewRoleplayAudioHeartbeat(
  db: Pick<PrismaClient, '$transaction'>,
  job: RoleplayAudioLeaseJob,
  workerId: string,
): Promise<boolean> {
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
    await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
    const renewed = await tx.roleplayAudioJob.updateMany({
      where: { id: job.id, status: 'PROCESSING', lockedBy: workerId },
      data: { lockedAt: new Date() },
    });
    return renewed.count === 1;
  }, { maxWait: 3000, timeout: 10000 });
}

/** Record a failed attempt under its current lease. The caller owns the
 * transaction and may notify only after it commits. No Storage mutation. */
export async function recordRoleplayAudioFailureIfLeaseOwned(
  tx: Pick<Prisma.TransactionClient, 'roleplayAudioJob' | 'roleplayResponse'>,
  job: ClaimedAudioJob,
  workerId: string,
  error: unknown,
  failedAt: Date,
): Promise<{ shouldRetry: boolean; backoffSeconds: number; message: string } | null> {
  const message = safeRoleplayAudioJobError(error);
  const shouldRetry = job.attempts < job.maxAttempts;
  const backoffSeconds = Math.min(300, 15 * (2 ** Math.max(0, job.attempts - 1)));
  const updated = await tx.roleplayAudioJob.updateMany({
    where: { id: job.id, status: 'PROCESSING', lockedBy: workerId, attempts: job.attempts },
    data: {
      status: shouldRetry ? 'PENDING' : 'FAILED',
      availableAt: shouldRetry ? new Date(failedAt.getTime() + backoffSeconds * 1000) : undefined,
      lockedAt: null,
      lockedBy: null,
      lastError: message,
      updatedAt: failedAt,
    },
  });
  if (updated.count !== 1) return null;
  if (!shouldRetry) {
    // Keep the existing terminal behavior for a missing/replaced response:
    // mark the owned job failed without touching an unrelated response.
    await tx.roleplayResponse.updateMany({
      where: { scenarioId: job.scenarioId, sourceAudioPath: job.sourceAudioPath },
      data: { audioStatus: 'FAILED', processingError: message.slice(0, 500) },
    });
  }
  return { shouldRetry, backoffSeconds, message };
}
