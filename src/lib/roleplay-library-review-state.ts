export type LibraryReviewScenario = { title: string; available: boolean; reviewCount?: number };

export const REVIEW_FILTERS = [
  { id: 'all', label: 'Todos' },
  { id: 'pending', label: 'Pendientes' },
  { id: 'checked', label: 'Comprobados' },
  { id: 'advisory', label: 'Con avisos' },
  { id: 'audio', label: 'Problemas de audio' },
] as const;
export type ReviewFilter = (typeof REVIEW_FILTERS)[number]['id'];

/** Derive ordered global indexes without mutating the review's local state.
 * A failed audio cannot count as checked or completed; advisories overlap. */
export function deriveLibraryReviewState(
  scenarios: readonly LibraryReviewScenario[],
  checked: ReadonlySet<number>,
  failed: ReadonlySet<number>,
  finished: ReadonlySet<number>,
) {
  const indices: Record<ReviewFilter, number[]> = { all: [], pending: [], checked: [], advisory: [], audio: [] };
  const playableIndices = new Set<number>();
  const failedIndices: number[] = [];
  let finishedCount = 0;
  for (const [index, scenario] of scenarios.entries()) {
    indices.all.push(index);
    if ((scenario.reviewCount ?? 0) > 0) indices.advisory.push(index);
    if (!scenario.available || failed.has(index)) {
      indices.audio.push(index);
      if (scenario.available && failed.has(index)) failedIndices.push(index);
      continue;
    }
    playableIndices.add(index);
    indices[checked.has(index) ? 'checked' : 'pending'].push(index);
    if (finished.has(index)) finishedCount++;
  }
  return { indices, playableIndices, failedIndices, finishedCount };
}

export function resolveLibraryReviewSelection(indices: readonly number[], requested: number) {
  const position = indices.indexOf(requested);
  const selectedPosition = position >= 0 ? position : 0;
  return {
    selected: indices[selectedPosition] ?? -1,
    previousIndex: selectedPosition > 0 ? indices[selectedPosition - 1] : undefined,
    followingIndex: indices[selectedPosition + 1],
  };
}
