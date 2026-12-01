import { classifyImportedSpeaker, studioProfileSearchText } from './speaker-profiles';
import type { TimedTranscriptCue } from './transcript';

const normalize = (value: string) => value.trim().toLocaleLowerCase('es')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Search only existing local reference metadata. An editorial profile never
 * establishes the actual spoken language; only an explicit label supplies it. */
export function matchesTimedCueSearch(cue: TimedTranscriptCue, index: number, query: string): boolean {
  if (!query) return true;
  const { speakerRole, language } = classifyImportedSpeaker(cue.speaker);
  const normalized = normalize(query);
  const languageQuery = /^idioma:\s*(.*)$/.exec(normalized);
  if (languageQuery) {
    switch (languageQuery[1]) {
      case 'en': case 'ingles': return language === 'en';
      case 'es': case 'espanol': return language === 'es';
      case 'pendiente': case 'desconocido': return language === 'unknown';
      default: return false;
    }
  }
  const profile = studioProfileSearchText(speakerRole);
  const profileQuery = /^perfil:\s*(.*)$/.exec(normalized);
  if (profileQuery) return Boolean(profileQuery[1]) && normalize(profile).includes(profileQuery[1]);
  // Preserve the original substring search over dialogue, labels and indexes.
  const originalQuery = query.trim().toLocaleLowerCase();
  return [cue.text, cue.speaker || '', String(index + 1)]
    .some(value => value.toLocaleLowerCase().includes(originalQuery)) ||
    normalize(profile).includes(normalized);
}
