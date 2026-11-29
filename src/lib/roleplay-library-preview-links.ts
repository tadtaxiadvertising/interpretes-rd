/** Per-request signing only. Input references must come from an already
 * authorized, validated database snapshot. No cross-request URL cache. */
const MAX_CONCURRENT_SIGNATURES = 4;

export async function signLibraryPreviewLinks(
  references: readonly string[],
  sign: (reference: string) => Promise<string>,
  onFailure: () => void,
): Promise<Array<string | null>> {
  const unique = [...new Set(references)];
  const results = new Map<string, string | null>();
  let cursor = 0;

  async function worker() {
    while (cursor < unique.length) {
      const reference = unique[cursor++];
      try {
        const url = await sign(reference);
        if (!url) throw new Error('Empty signed URL');
        results.set(reference, url);
      } catch {
        results.set(reference, null);
        onFailure();
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_SIGNATURES, unique.length) }, () => worker()));
  return references.map(reference => results.get(reference) ?? null);
}
