import 'server-only';
import type { Pool } from 'pg';
import { TranscriptionError } from './groq';
import { createFragmentLedger } from './fragment-ledger';
import { exportTranscriptSubtitles } from './subtitles';

type Database = Pick<Pool, 'connect' | 'query'>;
type Env = Record<string, string | undefined>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_SRT_BYTES = 1_000_000;

// Read-only, owner-bound reconstruction. Never returns partial fragments,
// digests, provider details or another administrator's transcript.
export async function readStudioTranscriptionResult(
  db: Database,
  ownerId: string,
  sourceId: string,
  batchId: string | null,
  env: Env = process.env,
): Promise<{ sourceId: string; batchId: string; srt: string }> {
  if (env.TRANSCRIPTION_ENABLED !== 'true' || env.TRANSCRIPTION_PRIVATE_SOURCE_ENABLED !== 'true' ||
      env.TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED !== 'true' ||
      env.TRANSCRIPTION_STORAGE_MAINTENANCE === 'true') throw new TranscriptionError('transcription_result_disabled');
  if (!ownerId || ownerId.length > 128 || !uuid.test(sourceId) || (batchId !== null && !uuid.test(batchId))) {
    throw new TranscriptionError('invalid_studio_source');
  }
  const sql = `
    SELECT b.id
    FROM transcription_private.batches b
    JOIN transcription_private.studio_sources s
      ON s.id=b.source_id::uuid AND s.owner_id=$2 AND b.source_kind='audio_studio'
    WHERE b.source_id=$1 AND s.status='READY' AND s.synthetic_confirmed
      AND s.expires_at>statement_timestamp()
      AND ($3::uuid IS NULL OR b.id=$3::uuid)
    ORDER BY b.created_at DESC
    LIMIT 1`;
  const [batch] = (await db.query<{ id: string }>(sql, [sourceId, ownerId, batchId])).rows;
  if (!batch) throw new TranscriptionError('transcript_not_ready');
  const transcript = await createFragmentLedger(db).reconstruct(batch.id);
  if (!transcript) throw new TranscriptionError('transcript_not_ready');
  const srt = exportTranscriptSubtitles(transcript.segments, 'srt');
  if (!srt.trim() || Buffer.byteLength(srt, 'utf8') > MAX_SRT_BYTES) {
    throw new TranscriptionError('transcript_result_too_large');
  }
  return { sourceId, batchId: batch.id, srt };
}
