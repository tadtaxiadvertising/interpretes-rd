import 'server-only';
import type { Pool } from 'pg';
import { TranscriptionError } from './groq';
import { createFragmentLedger } from './fragment-ledger';
import type { TranscriptReview } from './groq-text';

type Database = Pick<Pool, 'connect' | 'query'>;
type Reviewer = { review(original: string): Promise<TranscriptReview> };
type Env = Record<string, string | undefined>;
type Suggestion = { excerpt: string; suggestion: string; reason: string };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The provider adapter rejects inputs above 4000 characters, so every review
// window stays below that ceiling. The total ceiling bounds one request and
// keeps the advisory endpoint from turning a long transcript into many calls.
const MAX_CHUNK_CHARS = 4_000;
const MAX_REVIEW_CHARS = 20_000;
const MAX_SUGGESTIONS = 150;

/** Split transcript segments into provider-sized windows without losing text. */
export function chunkReviewText(segments: { text: string }[]): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const segment of segments) {
    const text = segment.text.trim();
    if (!text) continue;
    if (text.length > MAX_CHUNK_CHARS) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let start = 0; start < text.length; start += MAX_CHUNK_CHARS) {
        chunks.push(text.slice(start, start + MAX_CHUNK_CHARS));
      }
      continue;
    }
    const next = current ? `${current}\n${text}` : text;
    if (next.length > MAX_CHUNK_CHARS) {
      chunks.push(current);
      current = text;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function validSuggestion(item: unknown, chunk: string): item is Suggestion {
  if (!item || typeof item !== 'object') return false;
  const value = item as Record<string, unknown>;
  return typeof value.excerpt === 'string' && value.excerpt.trim().length > 0 && value.excerpt.length <= 500 &&
    chunk.includes(value.excerpt) &&
    typeof value.suggestion === 'string' && value.suggestion.trim().length > 0 && value.suggestion.length <= 500 &&
    typeof value.reason === 'string' && value.reason.length <= 500;
}

/**
 * Advisory text review for a fully reconstructed, owner-bound synthetic source.
 * Never mutates the transcript, never returns provider payloads and never
 * accepts partial results: one failed window aborts the whole review.
 */
export async function reviewStudioTranscription(
  db: Database,
  reviewer: Reviewer,
  ownerId: string,
  sourceId: string,
  batchId: string | null,
  env: Env = process.env,
): Promise<{ sourceId: string; batchId: string; model: string; reviewedChars: number; suggestions: Suggestion[] }> {
  if (env.TRANSCRIPTION_ENABLED !== 'true' || env.TRANSCRIPTION_TEXT_ENABLED !== 'true' ||
      env.TRANSCRIPTION_PRIVATE_SOURCE_ENABLED !== 'true' ||
      env.TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED !== 'true' ||
      env.TRANSCRIPTION_STORAGE_MAINTENANCE === 'true') {
    throw new TranscriptionError('text_review_disabled');
  }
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
  const chunks = chunkReviewText(transcript.segments);
  if (chunks.length === 0) throw new TranscriptionError('transcript_not_ready');
  const reviewedChars = chunks.reduce((total, chunk) => total + chunk.length, 0);
  if (reviewedChars > MAX_REVIEW_CHARS) throw new TranscriptionError('transcript_review_too_large');

  const suggestions: Suggestion[] = [];
  let model: string | null = null;
  for (const chunk of chunks) {
    const review = await reviewer.review(chunk);
    if (!review || review.original !== chunk || !Array.isArray(review.suggestions) ||
        typeof review.model !== 'string' || review.suggestions.length > 30) {
      throw new TranscriptionError('invalid_response');
    }
    if (model === null) model = review.model;
    else if (model !== review.model) throw new TranscriptionError('invalid_response');
    for (const item of review.suggestions) {
      if (!validSuggestion(item, chunk)) throw new TranscriptionError('invalid_response');
      suggestions.push({ excerpt: item.excerpt, suggestion: item.suggestion, reason: item.reason });
      if (suggestions.length > MAX_SUGGESTIONS) throw new TranscriptionError('invalid_response');
    }
  }
  return { sourceId, batchId: batch.id, model: model ?? '', reviewedChars, suggestions };
}
