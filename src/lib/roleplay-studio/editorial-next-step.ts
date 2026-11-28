export type EditorialNextStep = 'source' | 'transcript' | 'cuts' | 'issues' | 'confirm' | 'finish';

type EditorialProgress = {
  sourceReady: boolean;
  pendingTranscript: boolean;
  turnCount: number;
  issueCount: number;
  confirmedCount: number;
};

/** Editorial navigation only. Never authorizes publishing or replaces export checks. */
export function editorialNextStep(progress: EditorialProgress): EditorialNextStep {
  if (!progress.sourceReady) return 'source';
  if (progress.pendingTranscript) return 'transcript';
  if (!progress.turnCount) return 'cuts';
  if (progress.issueCount > 0) return 'issues';
  if (progress.confirmedCount !== progress.turnCount) return 'confirm';
  return 'finish';
}
