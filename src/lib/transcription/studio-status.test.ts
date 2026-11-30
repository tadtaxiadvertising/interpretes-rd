// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { readStudioTranscriptionStatus } from './studio-status';

const sourceId = '12345678-1234-4123-8123-123456789abc';
const batchId = 'abcdefab-abcd-4abc-9abc-abcdefabcdef';
const env = {
  TRANSCRIPTION_ENABLED: 'true',
  TRANSCRIPTION_PRIVATE_SOURCE_ENABLED: 'true',
};
const row = {
  id: batchId,
  total: 4,
  completed: 3,
  pending: 0,
  waiting_quota: 0,
  processing: 0,
  review_required: 1,
  updated_at: new Date('2026-11-30T01:00:00.000Z'),
};

describe('readStudioTranscriptionStatus', () => {
  it('returns only aggregate progress for the owner source', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [row] });
    const result = await readStudioTranscriptionStatus({ query } as never, 'admin-1', sourceId, env);
    expect(query).toHaveBeenCalledOnce();
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('s.owner_id=$2');
    expect(sql).toContain('s.id=b.source_id::uuid');
    expect(sql).toContain("b.source_kind='audio_studio'");
    expect(sql).not.toContain('result');
    expect(params).toEqual([sourceId, 'admin-1']);
    expect(result).toEqual([{
      id: batchId,
      total: 4,
      completed: 3,
      pending: 0,
      waitingQuota: 0,
      processing: 0,
      reviewRequired: 1,
      updatedAt: '2026-11-30T01:00:00.000Z',
      canReconstruct: false,
    }]);
  });

  it('marks a fully completed batch as reconstructable', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ ...row, completed: 4, review_required: 0 }] });
    const [result] = await readStudioTranscriptionStatus({ query } as never, 'admin-1', sourceId, env);
    expect(result.canReconstruct).toBe(true);
  });

  it('fails closed when flags are disabled or maintenance mode is active', async () => {
    const query = vi.fn();
    for (const flags of [
      { ...env, TRANSCRIPTION_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_PRIVATE_SOURCE_ENABLED: 'false' },
      { ...env, TRANSCRIPTION_STORAGE_MAINTENANCE: 'true' },
    ]) {
      await expect(readStudioTranscriptionStatus({ query } as never, 'admin-1', sourceId, flags))
        .rejects.toMatchObject({ code: 'transcription_status_disabled' });
    }
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects non-UUID sources and empty owners before querying', async () => {
    const query = vi.fn();
    await expect(readStudioTranscriptionStatus({ query } as never, 'admin-1', '../secret', env))
      .rejects.toMatchObject({ code: 'invalid_studio_source' });
    await expect(readStudioTranscriptionStatus({ query } as never, '', sourceId, env))
      .rejects.toMatchObject({ code: 'invalid_studio_source' });
    expect(query).not.toHaveBeenCalled();
  });
});
