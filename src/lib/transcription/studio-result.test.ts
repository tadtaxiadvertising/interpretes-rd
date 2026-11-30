// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ reconstruct: vi.fn() }));
vi.mock('./fragment-ledger', () => ({ createFragmentLedger: () => ({ reconstruct: m.reconstruct }) }));

import { readStudioTranscriptionResult } from './studio-result';

const sourceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const batchId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ownerId = 'admin-fixture';
const env = {
  TRANSCRIPTION_ENABLED: 'true',
  TRANSCRIPTION_PRIVATE_SOURCE_ENABLED: 'true',
  TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED: 'true',
};
const transcript = {
  text: 'Sí',
  segments: [{ start: 0, end: 1, text: 'Sí' }],
  reviewBoundaries: [],
};

function setup(rows: { id: string }[] = [{ id: batchId }]) {
  const query = vi.fn().mockResolvedValue({ rows, rowCount: rows.length });
  return { db: { query, connect: vi.fn() } as never, query };
}

describe('owner-bound Studio transcript reconstruction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.reconstruct.mockResolvedValue(transcript);
  });

  it('exports SRT only after every fragment is complete', async () => {
    const s = setup();
    const result = await readStudioTranscriptionResult(s.db, ownerId, sourceId, null, env);
    expect(result).toEqual({
      sourceId,
      batchId,
      srt: '1\n00:00:00,000 --> 00:00:01,000\nSí\n',
    });
    expect(m.reconstruct).toHaveBeenCalledWith(batchId);
    const [sql, params] = s.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('s.id=b.source_id::uuid');
    expect(sql).toContain("s.owner_id=$2");
    expect(sql).toContain("b.source_kind='audio_studio'");
    expect(params).toEqual([sourceId, ownerId, null]);
  });

  it('fails closed before database access when flags or inputs are invalid', async () => {
    const s = setup();
    for (const flags of [
      { ...env, TRANSCRIPTION_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_PRIVATE_SOURCE_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_STORAGE_MAINTENANCE: 'true' },
    ]) {
      await expect(readStudioTranscriptionResult(s.db, ownerId, sourceId, null, flags))
        .rejects.toMatchObject({ code: 'transcription_result_disabled' });
    }
    for (const args of [['', sourceId, null], [ownerId, 'not-a-uuid', null], [ownerId, sourceId, '../invalid']] as const) {
      await expect(readStudioTranscriptionResult(s.db, args[0], args[1], args[2], env))
        .rejects.toMatchObject({ code: 'invalid_studio_source' });
    }
    expect(s.query).not.toHaveBeenCalled();
    expect(m.reconstruct).not.toHaveBeenCalled();
  });

  it('does not call the ledger for a foreign or missing batch', async () => {
    const s = setup([]);
    await expect(readStudioTranscriptionResult(s.db, ownerId, sourceId, null, env))
      .rejects.toMatchObject({ code: 'transcript_not_ready' });
    expect(m.reconstruct).not.toHaveBeenCalled();
  });

  it('keeps partial fragments unavailable', async () => {
    const s = setup();
    m.reconstruct.mockResolvedValueOnce(null);
    await expect(readStudioTranscriptionResult(s.db, ownerId, sourceId, null, env))
      .rejects.toMatchObject({ code: 'transcript_not_ready' });
  });

  it('rejects an oversized reconstruction before returning it', async () => {
    const s = setup();
    m.reconstruct.mockResolvedValueOnce({
      text: 'x',
      segments: Array.from({ length: 40_000 }, (_, index) => ({ start: index, end: index + 0.5, text: 'x' })),
      reviewBoundaries: [],
    });
    await expect(readStudioTranscriptionResult(s.db, ownerId, sourceId, null, env))
      .rejects.toMatchObject({ code: 'transcript_result_too_large' });
  });
});
