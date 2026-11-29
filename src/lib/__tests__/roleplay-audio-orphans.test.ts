import { describe, it, expect } from 'vitest';
import {
  findOrphanMp3Paths,
  evaluateDeletionGuard,
  listMp3StoragePaths,
  DEFAULT_MAX_ORPHAN_DELETIONS,
  type StorageLister,
  type StorageListPage,
} from '../roleplay-audio-orphans';

describe('findOrphanMp3Paths', () => {
  it('keeps an MP3 referenced only as a READY response source', () => {
    // audio/mpeg uploads are stored as .mp3 and never get a processedAudioPath.
    const mp3 = 'responses/session-1/scenario-1/00000000-0000-4000-8000-000000000001.mp3';

    expect(findOrphanMp3Paths([mp3], [mp3, null, undefined, ''])).toEqual([]);
  });

  it('keeps an MP3 referenced by an in-flight audio job', () => {
    const mp3 = 'responses/session-1/scenario-1/upload.mp3';

    expect(findOrphanMp3Paths([mp3], [mp3])).toEqual([]);
  });

  it('keeps a processed MP3 whose source is WebM', () => {
    const mp3 = 'responses/session-1/scenario-1/upload.attempt-123.mp3';

    expect(findOrphanMp3Paths([mp3], ['responses/session-1/scenario-1/upload.webm', mp3])).toEqual([]);
  });

  it('detects an unreferenced MP3', () => {
    const orphan = 'responses/session-1/scenario-1/orphan.mp3';

    expect(findOrphanMp3Paths([orphan], ['responses/session-1/scenario-1/live.webm'])).toEqual([orphan]);
  });

  it('ignores non-MP3 objects even when unreferenced', () => {
    const stored = ['responses/s/orphan.webm', 'responses/s/orphan.mp4', 'responses/s/orphan.ogg'];

    expect(findOrphanMp3Paths(stored, [])).toEqual([]);
  });

  it('matches references case-insensitively and deduplicates results', () => {
    const stored = 'responses/s/Upload.MP3';

    expect(findOrphanMp3Paths([stored, stored], ['responses/s/upload.mp3'])).toEqual([]);
    expect(findOrphanMp3Paths([stored, stored], [])).toEqual([stored]);
  });
});

describe('evaluateDeletionGuard', () => {
  const base = {
    deleteMode: true,
    confirmation: 'DELETE',
    orphanCount: 3,
    maxDeleteRaw: undefined,
  } as const;

  it('allows a bounded, explicitly confirmed deletion', () => {
    const result = evaluateDeletionGuard(base);

    expect(result.allowed).toBe(true);
    expect(result.limit).toBe(DEFAULT_MAX_ORPHAN_DELETIONS);
  });

  it('rejects dry runs and missing or non-exact confirmation', () => {
    expect(evaluateDeletionGuard({ ...base, deleteMode: false }).allowed).toBe(false);
    expect(evaluateDeletionGuard({ ...base, confirmation: undefined }).allowed).toBe(false);
    expect(evaluateDeletionGuard({ ...base, confirmation: 'delete' }).allowed).toBe(false);
    expect(evaluateDeletionGuard({ ...base, confirmation: '' }).allowed).toBe(false);
  });

  it('rejects an empty or invalid orphan set', () => {
    expect(evaluateDeletionGuard({ ...base, orphanCount: 0 }).allowed).toBe(false);
    expect(evaluateDeletionGuard({ ...base, orphanCount: -1 }).allowed).toBe(false);
    expect(evaluateDeletionGuard({ ...base, orphanCount: Number.NaN }).allowed).toBe(false);
  });

  it('rejects a malformed limit instead of disabling the cap', () => {
    for (const maxDeleteRaw of ['abc', '0', '-5', '1.5']) {
      const result = evaluateDeletionGuard({ ...base, maxDeleteRaw });

      expect(result.allowed).toBe(false);
      expect(result.limit).toBe(DEFAULT_MAX_ORPHAN_DELETIONS);
    }
  });

  it('refuses to exceed the configured cap and accepts a valid raised cap', () => {
    expect(evaluateDeletionGuard({ ...base, maxDeleteRaw: '2' }).allowed).toBe(false);
    expect(evaluateDeletionGuard({ ...base, maxDeleteRaw: '10' }).allowed).toBe(true);
  });
});

describe('listMp3StoragePaths', () => {
  const mp3 = (index: number) => ({ name: `f${index}.mp3`, id: `id-${index}`, metadata: { size: 1 } });
  const folder = (name: string) => ({ name, id: null, metadata: null });
  const fullPage = Array.from({ length: 1000 }, (_, i) => mp3(i));
  const lastPage = [mp3(1000)];

  function fakeStorage(pages: Record<string, StorageListPage[]>) {
    const calls: Array<{ prefix: string; offset: number }> = [];
    const list: StorageLister = async (prefix, { offset }) => {
      calls.push({ prefix, offset });
      return (pages[prefix] ?? [])[offset / 1000] ?? { data: [], error: null };
    };
    return { list, calls };
  }

  it('paginates past the 1000-object Storage limit', async () => {
    const { list, calls } = fakeStorage({
      responses: [{ data: fullPage, error: null }, { data: lastPage, error: null }],
    });

    const paths = await listMp3StoragePaths(list);

    expect(paths).toHaveLength(1001);
    expect(calls).toEqual([
      { prefix: 'responses', offset: 0 },
      { prefix: 'responses', offset: 1000 },
    ]);
  });

  it('paginates inside folders as well', async () => {
    const { list, calls } = fakeStorage({
      responses: [{ data: [folder('s1')], error: null }],
      'responses/s1': [{ data: fullPage, error: null }, { data: lastPage, error: null }],
    });

    const paths = await listMp3StoragePaths(list);

    expect(paths).toHaveLength(1001);
    expect(paths[0]).toBe('responses/s1/f0.mp3');
    expect(calls.map((c) => c.prefix)).toEqual(['responses', 'responses/s1', 'responses/s1']);
  });

  it('reports the prefix and offset when Storage fails', async () => {
    const { list } = fakeStorage({ responses: [{ data: null, error: { message: 'boom' } }] });

    await expect(listMp3StoragePaths(list)).rejects.toThrow('list responses@0: boom');
  });

  it('ignores non-MP3 files and matches extensions case-insensitively', async () => {
    const { list } = fakeStorage({
      responses: [{
        data: [
          { name: 'A.MP3', id: 'a', metadata: {} },
          { name: 'b.webm', id: 'b', metadata: {} },
        ],
        error: null,
      }],
    });

    expect(await listMp3StoragePaths(list)).toEqual(['responses/A.MP3']);
  });
});
