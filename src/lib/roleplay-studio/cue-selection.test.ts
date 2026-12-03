import { describe, expect, it } from 'vitest';
import { parseTimedTranscript, parseTimedTranscriptForReview } from './transcript';
import { selectTimedCues, fillCompatibleTimedCueSelection, suggestRepresentativeTimedCueSelection } from './cue-selection';
import { validStudioRanges } from './compound-cuts';
import { STUDIO_MAX_EDITOR_SEGMENTS } from './draft';

function makeSubtitle(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const minutes = Math.floor(index / 60);
    const seconds = index % 60;
    const nextMinutes = Math.floor((index + 1) / 60);
    const nextSeconds = (index + 1) % 60;
    const ts = (m: number, s: number) =>
      `00:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},000`;
    return `${index + 1}\n${ts(minutes, seconds)} --> ${ts(nextMinutes, nextSeconds)}\nDoctor: Cue ${index + 1}`;
  }).join('\n\n');
}

describe('Long transcript selection for verified roleplay packages', () => {
  it('retains the canonical 25-scenario parser limits for existing callers', () => {
    expect(() => parseTimedTranscript(makeSubtitle(30))).toThrow();
  });

  it('parses up to 500 candidate turns without exporting them until selected', () => {
    const cues = parseTimedTranscriptForReview(makeSubtitle(80));
    expect(cues).toHaveLength(80);
    expect(cues[0].start).toBe(0);
    expect(cues[79].end).toBe(80);
    expect(selectTimedCues(cues, Array.from({ length: 25 }, (_, i) => i))).toHaveLength(25);
    expect(() => selectTimedCues(cues, Array.from({ length: 26 }, (_, i) => i))).toThrow(/25/);
  });

  it('separates expanded editorial selection from the unchanged package limits', () => {
    const cues = Array.from({ length: STUDIO_MAX_EDITOR_SEGMENTS + 1 }, (_, i) => ({
      start: i * 20, end: i * 20 + 19, text: 'Cue', speaker: 'Doctor',
    }));
    const indices = cues.map((_, i) => i);
    const expanded = fillCompatibleTimedCueSelection(cues, [0], indices, 'editor');
    expect(expanded).toHaveLength(STUDIO_MAX_EDITOR_SEGMENTS);
    expect(selectTimedCues(cues, expanded, 'editor')).toHaveLength(STUDIO_MAX_EDITOR_SEGMENTS);
    expect(() => selectTimedCues(cues, expanded)).toThrow(/25/);
    expect(() => selectTimedCues(cues, indices, 'editor')).toThrow(String(STUDIO_MAX_EDITOR_SEGMENTS));
    const overlapping = [cues[0], { ...cues[1], start: 10 }];
    expect(() => selectTimedCues(overlapping, [0, 1], 'editor')).toThrow(/solapadas/);
  });

  it('keeps the optimized editorial selection equivalent to canonical interval validation', () => {
    const cues = Array.from({ length: 800 }, (_, i) => ({
      start: i * 2 - (i % 11 === 0 ? 3 : 0),
      end: i * 2 + (i % 7 === 0 ? 4 : 1),
      text: 'Synthetic cue', speaker: i % 13 === 0 ? 'Interpreter' : 'Doctor',
    }));
    const indices = cues.map((_, i) => i).reverse();
    const chosen = [1, 7];
    const reference = [...chosen];
    for (const index of [...indices].sort((a, b) =>
      cues[a].end - cues[b].end || cues[a].start - cues[b].start || a - b)) {
      if (reference.length >= STUDIO_MAX_EDITOR_SEGMENTS) break;
      if (reference.includes(index) || cues[index].speaker === 'Interpreter') continue;
      try {
        selectTimedCues(cues, [...reference, index], 'editor');
        reference.push(index);
      } catch { /* invalid or overlapping candidate */ }
    }
    const actual = fillCompatibleTimedCueSelection(cues, chosen, indices, 'editor');
    expect(actual).toEqual(reference.sort((a, b) => a - b));
    expect(chosen).toEqual([1, 7]);
  });

  it('accepts overlapping source captions for review but never exports overlapping selected clips', () => {
    const input = `WEBVTT

00:00:00.000 --> 00:00:03.000
Doctor: First line

00:00:02.000 --> 00:00:05.000
Paciente: Overlapping line

00:00:05.000 --> 00:00:06.000
Doctor: Next line`;
    expect(() => parseTimedTranscript(input)).toThrow();
    const cues = parseTimedTranscriptForReview(input);
    expect(cues).toHaveLength(3);
    expect(() => selectTimedCues(cues, [0, 1])).toThrow(/solapadas/);
    expect(selectTimedCues(cues, [0, 2]).map(cue => cue.start)).toEqual([0, 5]);
  });


  it('suggests nonoverlapping cues but never auto-picks a labeled interpreter', () => {
    const cues = [
      { start: 0, end: 3, text: 'Doctor 1', speaker: 'Doctor' },
      { start: 2, end: 4, text: 'Overlap', speaker: 'Patient' },
      { start: 4, end: 6, text: 'Interpretation', speaker: 'Interpreter' },
      { start: 6, end: 8, text: 'Patient', speaker: 'Paciente' },
      { start: 9, end: 11, text: 'Unknown', speaker: null },
    ];
    expect(fillCompatibleTimedCueSelection(cues, [], [0, 1, 2, 3, 4]))
      .toEqual([0, 3, 4]);
    expect(selectTimedCues(cues, [0, 3, 4])).toHaveLength(3);
    // An administrator's already selected valid choices remain untouched.
    expect(fillCompatibleTimedCueSelection(cues, [1], [0, 2, 3, 4]))
      .toEqual([1, 3, 4]);
    expect(() => fillCompatibleTimedCueSelection(cues, [0, 1], [3]))
      .toThrow(/solapadas/);
  });

  it('obeys 25 scenarios and 15 minutes even when selecting across many pages', () => {
    const many = Array.from({ length: 40 }, (_, index) => ({
      start: index * 10, end: index * 10 + 3,
      speaker: 'Doctor', text: 'Cue',
    }));
    const picked = fillCompatibleTimedCueSelection(many, [], many.map((_, i) => i));
    expect(picked).toEqual(Array.from({ length: 25 }, (_, i) => i));
    const long = Array.from({ length: 8 }, (_, index) => ({
      start: index * 300, end: index * 300 + 280,
      speaker: 'Doctor', text: 'Cue',
    }));
    expect(fillCompatibleTimedCueSelection(long, [], long.map((_, i) => i)))
      .toEqual([0, 1, 2]);
    expect(selectTimedCues(long, [0, 1, 2])).toHaveLength(3);
  });

  it('does not mutate manual selections or candidate lists', () => {
    const cues = parseTimedTranscriptForReview(makeSubtitle(30));
    const chosen = [9, 2];
    const visible = [11, 10, 2, 9];
    expect(fillCompatibleTimedCueSelection(cues, chosen, visible)).toEqual([2, 9, 10, 11]);
    expect(chosen).toEqual([9, 2]);
    expect(visible).toEqual([11, 10, 2, 9]);
  });

  it('rejects corrupt manual selections and transcript size exhaustion', () => {
    const cues = parseTimedTranscriptForReview(makeSubtitle(30));
    expect(() => selectTimedCues(cues, [])).toThrow();
    expect(() => selectTimedCues(cues, [1, 1])).toThrow(/dos veces/);
    expect(() => selectTimedCues(cues, [100])).toThrow(/inexistente/);
    expect(() => selectTimedCues(cues, [-1])).toThrow(/inexistente/);
    expect(parseTimedTranscriptForReview(makeSubtitle(501))).toHaveLength(501);
  });

  it('accepts exact boundary durations from SRT in review, selection and editorial validation', () => {
    const raw = '00:03:32.003 --> 00:08:32.003\nDoctor: Exact five minutes';
    const cues = parseTimedTranscriptForReview(raw);
    expect(selectTimedCues(cues, [0])).toHaveLength(1);
    expect(suggestRepresentativeTimedCueSelection(cues, [0])).toEqual([0]);
    expect(validStudioRanges(cues[0], 600)).toEqual([{start:212.003,end:512.003}]);
    const invalid = {...cues[0], end:512.004};
    expect(() => selectTimedCues([invalid], [0])).toThrow(/tiempos inválidos/);
    expect(validStudioRanges(invalid, 600)).toBeNull();
    expect(() => selectTimedCues([{...cues[0], end:212.102}], [0])).toThrow(/tiempos inválidos/);
  });

  it('fails if the chosen source turns exceed the 15-minute exported audio budget', () => {
    const cues = Array.from({ length: 4 }, (_, i) => ({
      start: i * 270,
      end: (i + 1) * 270,
      speaker: 'Doctor',
      text: 'Review only',
    }));
    expect(() => selectTimedCues(cues, [0, 1, 2, 3])).toThrow(/15 minutos/);
  });
});
