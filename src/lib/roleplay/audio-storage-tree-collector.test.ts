import { describe, expect, it, vi } from 'vitest';
import { collectAudioStorageTree } from './audio-storage-tree-collector';
import { inspectAudioStorageInventory } from './audio-storage-inventory-evidence';

type List = Parameters<typeof collectAudioStorageTree>[1];
type Page = Awaited<ReturnType<List>>;
type Entry = Page['entries'][number];
const now = Date.UTC(2026, 11, 10, 12);
const manifest = { scopeId: 'a'.repeat(64), snapshotId: 'b'.repeat(64), expectedCount: 3, observedAtMs: now };
const object = (name: string): Entry => ({ kind: 'object', name, version: 'synthetic-version', sizeBytes: 123, updatedAtMs: now - 1000 });
const folder = (name: string): Entry => ({ kind: 'folder', name });
const tree: Record<string, Entry[]> = {
  '': [folder('base'), folder('ci')],
  base: [object('audio.mp3')],
  ci: [folder('session')],
  'ci/session': [object('response.old.mp3'), object('response.webm')],
};
const listFrom = (source: Record<string, Entry[]> = tree): List => async request => {
  const entries = source[request.prefix];
  if (!entries) throw new Error('Unknown fixture directory');
  const remaining = entries.filter(entry => request.after === null || entry.name > request.after);
  const batch = remaining.slice(0, request.limit);
  const { limit: _limit, ...identity } = request;
  return { ...identity, entries: batch, nextCursor: remaining.length > batch.length ? batch[batch.length - 1].name : null };
};
const collect = (list: List, count = 3, signal = new AbortController().signal) =>
  collectAudioStorageTree({ ...manifest, expectedCount: count }, list, signal, 1);
const blocked = { status: 'UNRESOLVED', inventoryComplete: false, deletionAuthorized: false, mutationAuthorized: false };

describe('staged hierarchical audio inventory', () => {
  it('traverses every prefix and page, preserves metadata, and feeds the structural verifier', async () => {
    const list = vi.fn(listFrom());
    const result = await collect(list);
    expect(result.status).toBe('COLLECTED');
    if (result.status !== 'COLLECTED') throw new Error('Expected fixture inventory');
    expect(list.mock.calls.map(([request]) => [request.prefix, request.after])).toEqual([
      ['', null], ['', 'base'], ['base', null], ['ci', null], ['ci/session', null], ['ci/session', 'response.old.mp3'],
    ]);
    expect(result.objectPages.flatMap(page => page.rows.map(row => row.path))).toEqual([
      'base/audio.mp3', 'ci/session/response.old.mp3', 'ci/session/response.webm',
    ]);
    expect(result.objectPages[0].rows[0]).toMatchObject({ version: 'synthetic-version', sizeBytes: 123, updatedAtMs: now - 1000 });
    const refs = { scopeId: manifest.scopeId, snapshotId: 'c'.repeat(64), expectedCount: 0 };
    expect(inspectAudioStorageInventory({
      projectOrigin: 'https://synthetic.example.invalid',
      candidatePath: 'ci/session/response.old.mp3', sourcePath: 'ci/session/response.webm',
      publishedPath: 'base/audio.mp3', objects: result.objects, objectPages: result.objectPages,
      references: refs, referencePages: [{ ...refs, after: null, nextCursor: null, rows: [] }],
    })).toMatchObject({ status: 'CONSISTENT', candidatePresent: true, sourcePresent: true, publishedPresent: true });
    expect(result.inventoryComplete).toBe(false);
    expect(result.mutationAuthorized).toBe(false);
    expect(result.deletionAuthorized).toBe(false);
  });

  it('repaginates more than 1000 globally sorted objects with an explicit terminal cursor', async () => {
    const entries = Array.from({ length: 1001 }, (_, i) => object('audio-' + String(i).padStart(4, '0') + '.mp3'));
    const list = vi.fn(listFrom({ '': entries }));
    const result = await collectAudioStorageTree({ ...manifest, expectedCount: entries.length }, list, new AbortController().signal);
    if (result.status !== 'COLLECTED') throw new Error('Expected fixture inventory');
    expect(list).toHaveBeenCalledTimes(2);
    expect(result.objectPages.map(page => page.rows.length)).toEqual([1000, 1]);
    expect(result.objectPages[0].nextCursor).toBe('audio-0999.mp3');
    expect(result.objectPages[1].after).toBe('audio-0999.mp3');
    expect(result.objectPages[1].nextCursor).toBeNull();
    expect(result.objectPages[1].rows[0].path).toBe('audio-1000.mp3');
    expect(result.inventoryComplete).toBe(false);
  });

  it('accepts an explicit empty root only with a matching count', async () => {
    const list = listFrom({ '': [] });
    const result = await collect(list, 0);
    expect(result).toMatchObject({ status: 'COLLECTED', objectPages: [{ after: null, nextCursor: null, rows: [] }], inventoryComplete: false });
    expect(await collect(list, 1)).toEqual(blocked);
  });

  it.each([
    { scopeId: 'd'.repeat(64) }, { snapshotId: 'd'.repeat(64) },
    { bucket: 'other' }, { prefix: 'other' }, { after: 'other' },
    { nextCursor: 'other' }, { entries: [folder('..')] },
    { entries: [folder('ci/session')] }, { entries: [folder('ci\n')] },
    { entries: [] }, { entries: [folder('base'), folder('ci')] },
  ])('rejects inconsistent provider pages: %j', async patch => {
    const source = listFrom();
    const list: List = async (request, signal) => ({ ...await source(request, signal), ...patch }) as Page;
    expect(await collect(list)).toEqual(blocked);
  });

  it.each([
    { sizeBytes: 0 }, { sizeBytes: NaN }, { version: '' },
    { version: 'private\nvalue' }, { updatedAtMs: now + 1 },
  ])('rejects invalid object metadata: %j', async patch => {
    const entry = { ...object('audio.mp3'), ...patch } as Entry;
    expect(await collect(listFrom({ '': [entry] }), 1)).toEqual(blocked);
  });

  it('rejects repeated entries and missing nested prefixes', async () => {
    const source = listFrom();
    const repeated: List = async (request, signal) => {
      const page = await source(request, signal);
      return request.after === 'base' ? { ...page, entries: [folder('base')] } : page;
    };
    expect(await collect(repeated)).toEqual(blocked);
    expect(await collect(listFrom({ '': [folder('ci')] }))).toEqual(blocked);
    expect(await collect(listFrom(), 4)).toEqual(blocked);
    expect(await collect(listFrom(), 2)).toEqual(blocked);
  });

  it('bounds prefix depth and provider call count without truncation', async () => {
    const deeper: List = async request => ({ ...request, entries: [folder('x')], nextCursor: null });
    expect(await collect(deeper, 0)).toEqual(blocked);
    const wide: List = async request => {
      const index = request.after === null ? 0 : Number(request.after.slice(1)) + 1;
      const name = 'a' + String(index).padStart(3, '0');
      return { ...request, entries: [object(name)], nextCursor: name };
    };
    const list = vi.fn(wide);
    expect(await collect(list, 101)).toEqual(blocked);
    expect(list).toHaveBeenCalledTimes(100);
  });

  it('fails closed when aborted during a read or when the provider throws', async () => {
    const controller = new AbortController();
    const source = listFrom();
    const list: List = async (request, signal) => {
      const page = await source(request, signal);
      controller.abort();
      return page;
    };
    expect(await collect(list, 3, controller.signal)).toEqual(blocked);
    expect(await collect(async () => { throw new Error('synthetic-private-token'); })).toEqual(blocked);
  });
});
