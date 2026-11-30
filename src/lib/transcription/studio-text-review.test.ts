// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ reconstruct: vi.fn() }));
vi.mock('./fragment-ledger', () => ({ createFragmentLedger: () => ({ reconstruct: m.reconstruct }) }));

import { TranscriptionError } from './groq';
import { chunkReviewText, reviewStudioTranscription } from './studio-text-review';

const sourceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const batchId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ownerId = 'admin-fixture';
const env = {
  TRANSCRIPTION_ENABLED: 'true',
  TRANSCRIPTION_TEXT_ENABLED: 'true',
  TRANSCRIPTION_PRIVATE_SOURCE_ENABLED: 'true',
  TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED: 'true',
};
const model = 'openai/gpt-oss-20b' as const;

function transcript(texts: string[]) {
  return {
    text: texts.join('\n'),
    segments: texts.map((text, index) => ({ start: index, end: index + 1, text })),
    reviewBoundaries: [],
  };
}
function setup(rows: { id: string }[] = [{ id: batchId }]) {
  const query = vi.fn().mockResolvedValue({ rows, rowCount: rows.length });
  return { db: { query, connect: vi.fn() } as never, query };
}
const reviewer = (suggestions: { excerpt: string; suggestion: string; reason: string }[] = []) => ({
  review: vi.fn(async (original: string) => ({ original, suggestions, model })),
});

describe('Studio advisory text review', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.reconstruct.mockResolvedValue(transcript(['Sí', 'No']));
  });

  it('fails closed before any database or provider work when flags are off', async () => {
    const s = setup();
    for (const flags of [
      { ...env, TRANSCRIPTION_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_TEXT_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_PRIVATE_SOURCE_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_STORAGE_MAINTENANCE: 'true' },
    ]) {
      await expect(reviewStudioTranscription(s.db, reviewer(), ownerId, sourceId, null, flags))
        .rejects.toMatchObject({ code: 'text_review_disabled' });
    }
    expect(s.query).not.toHaveBeenCalled();
    expect(m.reconstruct).not.toHaveBeenCalled();
  });

  it('rejects invalid owners and identifiers before querying', async () => {
    const s = setup();
    for (const args of [['', sourceId, null], [ownerId, 'not-a-uuid', null], [ownerId, sourceId, '../invalid']] as const) {
      await expect(reviewStudioTranscription(s.db, reviewer(), args[0], args[1], args[2], env))
        .rejects.toMatchObject({ code: 'invalid_studio_source' });
    }
    expect(s.query).not.toHaveBeenCalled();
  });

  it('does not review a foreign, missing or partial batch', async () => {
    const missing = setup([]);
    await expect(reviewStudioTranscription(missing.db, reviewer(), ownerId, sourceId, null, env))
      .rejects.toMatchObject({ code: 'transcript_not_ready' });
    const partial = setup();
    m.reconstruct.mockResolvedValueOnce(null);
    await expect(reviewStudioTranscription(partial.db, reviewer(), ownerId, sourceId, null, env))
      .rejects.toMatchObject({ code: 'transcript_not_ready' });
    expect(m.reconstruct).toHaveBeenCalledTimes(1);
    const empty = setup();
    m.reconstruct.mockResolvedValueOnce(transcript(['', '   ']));
    await expect(reviewStudioTranscription(empty.db, reviewer(), ownerId, sourceId, null, env))
      .rejects.toMatchObject({ code: 'transcript_not_ready' });
  });

  it('keeps every review window within the provider limit and preserves text', () => {
    const long = 'x'.repeat(9_000);
    expect(chunkReviewText([{ text: long }]).map(chunk => chunk.length)).toEqual([4_000, 4_000, 1_000]);
    const packed = chunkReviewText([{ text: 'a'.repeat(3_000) }, { text: 'b'.repeat(3_000) }, { text: '' }]);
    expect(packed).toEqual(['a'.repeat(3_000), 'b'.repeat(3_000)]);
    expect(packed.join('')).toBe('a'.repeat(3_000) + 'b'.repeat(3_000));
  });

  it('reviews each window sequentially and returns advisory suggestions only', async () => {
    const s = setup();
    m.reconstruct.mockResolvedValueOnce(transcript(['a'.repeat(3_000), 'b'.repeat(3_000)]));
    const review = vi.fn(async (original: string) => ({
      original,
      suggestions: [{ excerpt: original.slice(0, 2), suggestion: 'Revisado', reason: 'Puntuación' }],
      model,
    }));
    const result = await reviewStudioTranscription(s.db, { review }, ownerId, sourceId, null, env);
    expect(review).toHaveBeenCalledTimes(2);
    expect(review.mock.calls[0][0]).toBe('a'.repeat(3_000));
    expect(review.mock.calls[1][0]).toBe('b'.repeat(3_000));
    expect(result).toEqual({
      sourceId,
      batchId,
      model,
      reviewedChars: 6_000,
      suggestions: [
        { excerpt: 'aa', suggestion: 'Revisado', reason: 'Puntuación' },
        { excerpt: 'bb', suggestion: 'Revisado', reason: 'Puntuación' },
      ],
    });
  });

  it('rejects an oversized transcript without calling the provider', async () => {
    const s = setup();
    m.reconstruct.mockResolvedValueOnce(transcript(['x'.repeat(20_001)]));
    const review = vi.fn();
    await expect(reviewStudioTranscription(s.db, { review }, ownerId, sourceId, null, env))
      .rejects.toMatchObject({ code: 'transcript_review_too_large' });
    expect(review).not.toHaveBeenCalled();
  });

  it('aborts the whole review when a later window fails, returning no partial text', async () => {
    const s = setup();
    m.reconstruct.mockResolvedValueOnce(transcript(['a'.repeat(3_000), 'b'.repeat(3_000)]));
    const review = vi.fn()
      .mockResolvedValueOnce({ original: 'a'.repeat(3_000), suggestions: [], model })
      .mockRejectedValueOnce(new TranscriptionError('local_text_quota_exhausted'));
    await expect(reviewStudioTranscription(s.db, { review }, ownerId, sourceId, null, env))
      .rejects.toMatchObject({ code: 'local_text_quota_exhausted' });
    expect(review).toHaveBeenCalledTimes(2);
  });

  it('rejects suggestions that are not verbatim excerpts of their window', async () => {
    const s = setup();
    const review = vi.fn(async (original: string) => ({
      original,
      suggestions: [{ excerpt: 'no aparece', suggestion: 'Cambio', reason: 'Estilo' }],
      model,
    }));
    await expect(reviewStudioTranscription(s.db, { review }, ownerId, sourceId, null, env))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('rejects mismatched original text or mixed models from the reviewer', async () => {
    const s = setup();
    const wrongOriginal = vi.fn(async () => ({
      original: 'otro texto',
      suggestions: [],
      model,
    }));
    await expect(reviewStudioTranscription(s.db, { review: wrongOriginal }, ownerId, sourceId, null, env))
      .rejects.toMatchObject({ code: 'invalid_response' });

    m.reconstruct.mockResolvedValueOnce(transcript(['a'.repeat(3_000), 'b'.repeat(3_000)]));
    const mixed = vi.fn()
      .mockResolvedValueOnce({ original: 'a'.repeat(3_000), suggestions: [], model })
      .mockResolvedValueOnce({
        original: 'b'.repeat(3_000), suggestions: [],
        model: 'openai/gpt-oss-120b' as const,
      });
    await expect(reviewStudioTranscription(s.db, { review: mixed }, ownerId, sourceId, null, env))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });
});
