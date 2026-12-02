import type { Transcript } from './groq';

type Cue = Transcript['segments'][number];
type Word = { word: string; start: number; end: number };
const normalized = (s: string) => s.trim().replace(/\s+/g, ' ');

// Speech timing is not speaker diarization. Split only using real word
// timestamps and lossless text alignment. On ambiguous metadata retain the
// provider cue verbatim; never interpolate, reorder or silently discard words.
export function refineGroqTurns(segments: Cue[], raw: unknown): Cue[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 40000) return segments;
  const words: Word[] = [];
  let lastEnd = 0;
  for (const value of raw) {
    if (!value || typeof value.word !== 'string' || !value.word.trim() ||
        typeof value.start !== 'number' || typeof value.end !== 'number' ||
        !Number.isFinite(value.start) || !Number.isFinite(value.end) ||
        value.start < lastEnd || value.end <= value.start) return segments;
    words.push({ word: value.word.trim(), start: value.start, end: value.end });
    lastEnd = value.end;
  }
  const output: Cue[] = [];
  let cursor = 0;
  for (const segment of segments) {
    // Do not assign words across overlapping or out-of-order source cues.
    if (output.length && segment.start < output[output.length - 1].end) return segments;
    const first = cursor;
    while (cursor < words.length && words[cursor].start < segment.end) cursor++;
    const group = words.slice(first, cursor);
    if (!group.length || group[0].start < segment.start ||
        group[group.length - 1].end > segment.end ||
        normalized(group.map(w => w.word).join(' ')) !== normalized(segment.text)) {
      output.push(segment);
      continue;
    }
    const cuts: number[] = [0];
    for (let i = 1; i < group.length; i++) {
      const gap = group[i].start - group[i - 1].end;
      const since = group[i - 1].end - group[cuts[cuts.length - 1]].start;
      const remaining = group[group.length - 1].end - group[i].start;
      // A pause or a sentence boundary with a pause is an editorial hint,
      // not proof of a different speaker. Preserve short utterances.
      if (since >= 0.15 && remaining >= 0.15 &&
          (gap >= 0.55 || (gap >= 0.15 && /[.!?…]["'”’)]?$/.test(group[i - 1].word)))) cuts.push(i);
    }
    if (cuts.length === 1) { output.push(segment); continue; }
    cuts.push(group.length);
    for (let i = 0; i < cuts.length - 1; i++) {
      const part = group.slice(cuts[i], cuts[i + 1]);
      output.push({ start: i === 0 ? segment.start : part[0].start,
        end: i === cuts.length - 2 ? segment.end : part[part.length - 1].end,
        text: part.map(w => w.word).join(' ') });
    }
  }
  // Preserve unaligned source words by refusing any refinement of that response.
  return cursor === words.length && output.length <= 10000 ? output : segments;
}
