import { classifyImportedSpeaker, hasStudioProfileLanguageMismatch } from './speaker-profiles';
import type { TimedTranscriptCue } from './transcript';

/**
 * Read-only, local metadata for the SRT review. These counts never infer
 * actual voices/languages and never include or transmit transcript text.
 */
export type TimedCueReviewSummary = {
  unknownSpeakers: number;
  originalInterpreters: number;
  unknownLanguages: number;
  languageMismatches: number;
  longCues: number;
  sourceThirds: number | null;
};

/**
 * Identify both sides of every overlapping pair among *selected* SRT cues.
 * Input may contain duplicate or invalid indexes while an administrator is
 * editing. This is a read-only review hint, never a correction to timestamps,
 * speaker identity or the chosen selection.
 *
 * Sorting plus a linear sweep identifies every conflicting interval in
 * O(n log n) time, including nested cues and large source transcripts.
 */
export function overlappingSelectedTimedCueIndices(
  cues: readonly TimedTranscriptCue[],
  indices: readonly number[],
): number[] {
  const selected = [...new Set(indices)]
    .filter(index => Number.isSafeInteger(index) && index >= 0 && index < cues.length)
    .filter(index => {
      const cue = cues[index];
      return Number.isFinite(cue.start) && Number.isFinite(cue.end) &&
        cue.start >= 0 && cue.end > cue.start;
    })
    .sort((left, right) => cues[left].start - cues[right].start ||
      cues[left].end - cues[right].end || left - right);
  const overlaps = new Set<number>();

  let farthest: number | undefined;
  for (const index of selected) {
    const cue = cues[index];
    // The earlier interval with the greatest end is a sufficient witness.
    // Any other earlier interval that overlaps this cue must already have
    // overlapped that witness or been the witness itself when visited.
    if (farthest !== undefined && cue.start < cues[farthest].end) {
      overlaps.add(farthest);
      overlaps.add(index);
    }
    if (farthest === undefined || cue.end > cues[farthest].end) farthest = index;
  }
  return [...overlaps].sort((a, b) => a - b);
}

/** Identify candidate turns requiring an operator's attention, without inferring voices. */
export function cueRequiresEditorialReview(cue: TimedTranscriptCue): boolean {
  const { speakerRole, language } = classifyImportedSpeaker(cue.speaker);
  return Boolean(cue.acousticReview) || speakerRole === 'unknown' || speakerRole === 'interpreter' || language === 'unknown' ||
    hasStudioProfileLanguageMismatch(speakerRole, language) ||
    (Number.isFinite(cue.start) && Number.isFinite(cue.end) &&
      cue.end - cue.start > 60);
}

export function summarizeTimedCueReview(
  cues: readonly TimedTranscriptCue[],
  indices: readonly number[],
  sourceDurationSeconds: number,
): TimedCueReviewSummary {
  const validDuration = Number.isFinite(sourceDurationSeconds) && sourceDurationSeconds >= 180;
  const thirds = new Set<number>();
  let unknownSpeakers = 0;
  let originalInterpreters = 0;
  let unknownLanguages = 0;
  let languageMismatches = 0;
  let longCues = 0;

  for (const index of new Set(indices)) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= cues.length) continue;
    const cue = cues[index];
    const { speakerRole, language } = classifyImportedSpeaker(cue.speaker);
    if (speakerRole === 'unknown') unknownSpeakers++;
    if (speakerRole === 'interpreter') originalInterpreters++;
    if (speakerRole !== 'interpreter' && language === 'unknown') unknownLanguages++;
    if (hasStudioProfileLanguageMismatch(speakerRole, language)) languageMismatches++;
    if (Number.isFinite(cue.start) && Number.isFinite(cue.end) &&
        cue.end - cue.start > 60) longCues++;
    if (validDuration && Number.isFinite(cue.start) &&
        cue.start >= 0 && cue.start <= sourceDurationSeconds) {
      thirds.add(Math.min(2, Math.floor(3 * cue.start / sourceDurationSeconds)));
    }
  }

  return {
    unknownSpeakers,
    originalInterpreters,
    unknownLanguages,
    languageMismatches,
    longCues,
    sourceThirds: validDuration ? thirds.size : null,
  };
}
