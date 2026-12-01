import { describe, expect, it } from 'vitest';
import { matchesTimedCueSearch } from './cue-search';
import type { TimedTranscriptCue } from './transcript';

const cue = (speaker: string | null, text = 'Reference'): TimedTranscriptCue => ({
  speaker, text, start: 0, end: 1,
});

describe('imported transcript search', () => {
  it('preserves substring search for source labels, reference text and turn numbers', () => {
    const item = cue('Doctor (EN)', 'Special case');
    expect(matchesTimedCueSearch(item, 12, 'special case')).toBe(true);
    expect(matchesTimedCueSearch(item, 12, 'doctor')).toBe(true);
    expect(matchesTimedCueSearch(item, 12, '13')).toBe(true);
    expect(matchesTimedCueSearch(item, 12, 'missing')).toBe(false);
    expect(matchesTimedCueSearch(item, 12, '')).toBe(true);
  });

  it('finds visible editorial profiles without inferring roles from the dialogue', () => {
    expect(matchesTimedCueSearch(cue('Doctor'), 0, 'cliente')).toBe(true);
    expect(matchesTimedCueSearch(cue('Nurse'), 0, 'perfil: cliente')).toBe(true);
    expect(matchesTimedCueSearch(cue('Patient'), 0, 'perfil: hispanohablante')).toBe(true);
    expect(matchesTimedCueSearch(cue('Interpreter'), 0, 'perfil: interprete')).toBe(true);
    expect(matchesTimedCueSearch(cue('Speaker 1', 'Doctor'), 0, 'perfil: cliente')).toBe(false);
    expect(matchesTimedCueSearch(cue('Speaker 1'), 0, 'perfil: sin perfil')).toBe(true);
    expect(matchesTimedCueSearch(cue('Doctor'), 0, 'perfil:')).toBe(false);
  });

  it('uses only explicit language labels, including numbered speakers and mismatches', () => {
    expect(matchesTimedCueSearch(cue('Doctor (ES)'), 0, 'idioma: español')).toBe(true);
    expect(matchesTimedCueSearch(cue('Doctor (ES)'), 0, 'idioma: en')).toBe(false);
    expect(matchesTimedCueSearch(cue('Patient (EN)'), 0, 'IDIOMA: inglés')).toBe(true);
    expect(matchesTimedCueSearch(cue('Speaker 2 (ES)'), 0, 'idioma: es')).toBe(true);
    expect(matchesTimedCueSearch(cue('Doctor', 'ES español'), 0, 'idioma: es')).toBe(false);
    expect(matchesTimedCueSearch(cue('Doctor'), 0, 'idioma: pendiente')).toBe(true);
    expect(matchesTimedCueSearch(cue(null), 0, 'idioma: desconocido')).toBe(true);
    expect(matchesTimedCueSearch(cue('Doctor (EN)'), 0, 'idioma: fr')).toBe(false);
    expect(matchesTimedCueSearch(cue('Doctor (EN)'), 0, 'idioma:')).toBe(false);
  });
});
