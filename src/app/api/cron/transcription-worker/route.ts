import { NextResponse } from 'next/server';
import { getRawPool } from '@/lib/prisma';
import { authorizeTranscriptionWorkerCron } from '@/lib/transcription/cron-auth';
import { fragmentProcessingEnabled } from '@/lib/transcription/fragment-processor';
import {
  runOneServiceTranscriptionJob,
  serviceWorkerEnabled,
} from '@/lib/transcription/service-worker';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function response(body: object, status: number, extra?: Record<string, string>) {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Authorization', ...extra },
  });
}

// One scheduler invocation per process at a time. A second overlapping call is
// told to retry later instead of waiting on the internal queue with a request
// that may time out and abort. Cross-process safety remains in SKIP LOCKED.
let workerInFlight = false;

/**
 * Dedicated scheduler entry point for the private transcription worker.
 *
 * One invocation claims at most one already-authorized job. Concurrency is
 * governed by `FOR UPDATE SKIP LOCKED` in the job repository, so overlapping
 * scheduler runs never process the same job twice. The route accepts no body,
 * no cookies and no user identity; the scheduler authenticates with its own
 * 64-hex credential. With the worker flags off it returns 503 before opening
 * the database or touching a provider.
 */
export async function POST(request: Request) {
  if (!authorizeTranscriptionWorkerCron(
    request.headers.get('authorization'),
    process.env.TRANSCRIPTION_WORKER_CRON_SECRET,
  )) {
    return response({ status: 'unauthorized' }, 401);
  }
  if (!serviceWorkerEnabled(process.env) || !fragmentProcessingEnabled(process.env)) {
    return response({ status: 'disabled' }, 503);
  }
  if (workerInFlight) return response({ status: 'busy' }, 429, { 'Retry-After': '60' });
  workerInFlight = true;
  try {
    const outcome = await runOneServiceTranscriptionJob(
      getRawPool(),
      request.signal,
      process.env,
    );
    if (outcome === 'disabled') return response({ status: 'disabled' }, 503);
    // idle/completed/deferred/review_required/failed/lease_lost are durable
    // outcomes, not transport failures. 200 prevents a scheduler from retrying
    // a terminal job automatically; the next scheduled run claims new work.
    return response({ status: outcome }, 200);
  } catch {
    // Never log lease tokens, source IDs, provider payloads or raw error text.
    return response({ status: 'unavailable' }, 503);
  } finally {
    workerInFlight = false;
  }
}
