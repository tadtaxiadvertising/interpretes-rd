// Isolated substitute for the authenticated Next.js server action.
export async function readAudioStudioEditorPreferences() {
  return {excludeInterpreterByDefault:true,compactViewDefault:'auto',protocolLanguageDefault:'en'} as const;
}
