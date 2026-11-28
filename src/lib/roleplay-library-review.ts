type ScenarioMetadata = {
  title: string;
  studioTurn: number | null;
  studioSpeaker: string | null;
  studioLanguage: string | null;
  scriptPrompt: string | null;
};

export type LibraryReviewFinding = { code: 'title' | 'metadata' | 'speaker' | 'language' | 'instructions'; message: string };

/** Advisory only. A stored speaker number does not establish an editorial
 * role, and metadata never proves the actual language of the recording. */
export function libraryReviewFindings(scenario: ScenarioMetadata): LibraryReviewFinding[] {
  const findings: LibraryReviewFinding[] = [];
  if (!scenario.title.trim()) findings.push({ code: 'title', message: 'Comprueba el título del escenario.' });
  if (scenario.studioTurn === null && scenario.studioSpeaker === null && scenario.studioLanguage === null) {
    findings.push({ code: 'metadata', message: 'Sin metadatos de Audio Studio. Comprueba el hablante y el idioma al escuchar.' });
  } else {
    if (!['speaker_1', 'speaker_2', 'speaker_3'].includes(scenario.studioSpeaker ?? '')) {
      findings.push({ code: 'speaker', message: 'Hablante no identificado mediante un código reconocido. Comprueba la grabación.' });
    }
    if (scenario.studioLanguage !== 'en' && scenario.studioLanguage !== 'es') {
      findings.push({ code: 'language', message: scenario.studioLanguage === 'mixed'
        ? 'Idioma mixto registrado. Comprueba si la intervención necesita separación.'
        : 'Idioma no identificado. Comprueba el idioma de la grabación.' });
    }
  }
  if (!scenario.scriptPrompt?.trim()) findings.push({ code: 'instructions', message: 'Sin instrucciones específicas. Comprueba si hacen falta para esta práctica.' });
  return findings;
}
