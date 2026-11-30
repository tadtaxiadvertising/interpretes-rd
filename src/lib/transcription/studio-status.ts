import 'server-only';
import type { Pool } from 'pg';
import { TranscriptionError } from './groq';

type Database = Pick<Pool, 'query'>;
type Env = Record<string, string | undefined>;
type StatusRow = {
  id: string;
  total: number;
  completed: number;
  pending: number;
  waiting_quota: number;
  processing: number;
  review_required: number;
  updated_at: Date | null;
};
export type StudioTranscriptionBatchStatus = {
  id: string;
  total: number;
  completed: number;
  pending: number;
  waitingQuota: number;
  processing: number;
  reviewRequired: number;
  updatedAt: string | null;
  canReconstruct: boolean;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Read-only progress for an administrator's own synthetic Studio source.
// Never returns transcript text, digests, signed URLs or another owner's rows.
export async function readStudioTranscriptionStatus(
  db: Database,
  ownerId: string,
  sourceId: string,
  env: Env = process.env,
): Promise<StudioTranscriptionBatchStatus[]> {
  if (env.TRANSCRIPTION_ENABLED !== 'true' || env.TRANSCRIPTION_PRIVATE_SOURCE_ENABLED !== 'true' ||
      env.TRANSCRIPTION_STORAGE_MAINTENANCE === 'true') throw new TranscriptionError('transcription_status_disabled');
  if (!ownerId || ownerId.length > 128 || !uuid.test(sourceId)) throw new TranscriptionError('invalid_studio_source');
  const result = await db.query<StatusRow>(`
    SELECT b.id, b.chunk_count::int AS total,
      COALESCE(SUM(CASE WHEN f.status='COMPLETED' THEN 1 ELSE 0 END),0)::int AS completed,
      COALESCE(SUM(CASE WHEN f.status='PENDING' THEN 1 ELSE 0 END),0)::int AS pending,
      COALESCE(SUM(CASE WHEN f.status='WAITING_QUOTA' THEN 1 ELSE 0 END),0)::int AS waiting_quota,
      COALESCE(SUM(CASE WHEN f.status='PROCESSING' THEN 1 ELSE 0 END),0)::int AS processing,
      COALESCE(SUM(CASE WHEN f.status='REVIEW_REQUIRED' THEN 1 ELSE 0 END),0)::int AS review_required,
      MAX(f.updated_at) AS updated_at
    FROM transcription_private.batches b
    JOIN transcription_private.studio_sources s
      ON s.id=b.source_id::uuid AND s.owner_id=$2 AND b.source_kind='audio_studio'
    LEFT JOIN transcription_private.fragments f ON f.batch_id=b.id
    WHERE b.source_id=$1
    GROUP BY b.id, b.chunk_count
    ORDER BY b.created_at DESC
    LIMIT 20`, [sourceId, ownerId]);
  return result.rows.map(row => ({
    id: row.id,
    total: row.total,
    completed: row.completed,
    pending: row.pending,
    waitingQuota: row.waiting_quota,
    processing: row.processing,
    reviewRequired: row.review_required,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    canReconstruct: row.total > 0 && row.completed === row.total,
  }));
}
