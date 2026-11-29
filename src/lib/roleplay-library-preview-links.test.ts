import { describe, expect, it, vi } from 'vitest';
import { signLibraryPreviewLinks } from './roleplay-library-preview-links';

describe('library preview link signing', () => {
  it('preserves order, deduplicates repeated references and isolates errors', async () => {
    const sign = vi.fn(async (reference: string) => {
      if (reference === 'missing') throw new Error('private storage details');
      if (reference === 'empty') return '';
      return 'https://storage.invalid/' + reference;
    });
    const failed = vi.fn();
    const urls = await signLibraryPreviewLinks(['one','missing','two','one','empty','missing'], sign, failed);
    expect(urls).toEqual(['https://storage.invalid/one',null,'https://storage.invalid/two','https://storage.invalid/one',null,null]);
    expect(sign).toHaveBeenCalledTimes(4);
    expect(failed).toHaveBeenCalledTimes(2);
    expect(failed.mock.calls).toEqual([[],[]]);
  });

  it('keeps at most four concurrent signing requests and does not reorder scenarios', async () => {
    const pending = new Map<string, (value: string) => void>();
    let peak = 0;
    const sign = vi.fn((reference: string) => new Promise<string>(resolve => {
      pending.set(reference, value => { pending.delete(reference); resolve(value); });
      peak = Math.max(peak, pending.size);
    }));
    const references = ['a','b','c','d','e','f','g'];
    const result = signLibraryPreviewLinks(references, sign, vi.fn());
    expect([...pending.keys()]).toEqual(['a','b','c','d']);
    for (const reference of ['d','c','b','a','g','f','e']) {
      const resolve = pending.get(reference);
      expect(resolve).toBeDefined();
      resolve?.('https://storage.invalid/' + reference);
      await Promise.resolve();
    }
    expect(await result).toEqual(references.map(reference => 'https://storage.invalid/' + reference));
    expect(peak).toBe(4);
  });

  it('does not cache signed URLs across page requests or sign an empty list', async () => {
    const sign = vi.fn()
      .mockResolvedValueOnce('https://storage.invalid/first')
      .mockResolvedValueOnce('https://storage.invalid/second');
    expect(await signLibraryPreviewLinks([], sign, vi.fn())).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
    expect(await signLibraryPreviewLinks(['same'], sign, vi.fn())).toEqual(['https://storage.invalid/first']);
    expect(await signLibraryPreviewLinks(['same'], sign, vi.fn())).toEqual(['https://storage.invalid/second']);
    expect(sign).toHaveBeenCalledTimes(2);
  });
});
