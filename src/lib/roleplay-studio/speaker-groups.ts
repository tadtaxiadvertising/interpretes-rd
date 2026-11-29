import { parseNumberedSpeakerLabel, studioEditorialProfile, titleAfterProfileChange, type StudioLanguage, type StudioSpeakerRole } from './speaker-profiles';

/** Only explicit, numbered diarization labels; never infer identities from names or roles. */
export function sourceSpeakerGroup(label: string | null): string | undefined {
  return parseNumberedSpeakerLabel(label)?.group;
}

type GroupTurn = { id: string; start: number; title: string; speakerRole: StudioSpeakerRole;
  language: StudioLanguage; sourceSpeakerGroup?: string };

type PropagationOptions = { visibleIds?: ReadonlySet<string>; protectedIds?: ReadonlySet<string> };

export type SpeakerPropagationPreview = {
  eligibleIds: ReadonlySet<string>;
  hidden: number;
  protected: number;
  incompatible: number;
};

/** A read-only preview: no sorting, retitling, or allocation of new turns.
 * Categories are disjoint; already matching visible, unconfirmed turns need no change. */
export function inspectSpeakerProfilePropagation(
  turns: readonly GroupTurn[], activeId: string, options: PropagationOptions = {},
): SpeakerPropagationPreview {
  const eligibleIds = new Set<string>();
  const result = { eligibleIds, hidden: 0, protected: 0, incompatible: 0 };
  const active = turns.find(turn => turn.id === activeId);
  const profile = active && studioEditorialProfile(active.speakerRole);
  if (!active?.sourceSpeakerGroup || !profile || profile.role === 'interpreter' ||
      active.language !== profile.language || (options.visibleIds && !options.visibleIds.has(active.id))) return result;
  for (const turn of turns) {
    if (turn.id === activeId || turn.sourceSpeakerGroup !== active.sourceSpeakerGroup) continue;
    if (options.visibleIds && !options.visibleIds.has(turn.id)) { result.hidden++; continue; }
    if (options.protectedIds?.has(turn.id)) { result.protected++; continue; }
    if ((turn.speakerRole !== 'unknown' && turn.speakerRole !== active.speakerRole) ||
        (turn.language !== 'unknown' && turn.language !== profile.language)) {
      result.incompatible++;
      continue;
    }
    if (turn.speakerRole !== active.speakerRole || turn.language !== active.language) eligibleIds.add(turn.id);
  }
  return result;
}

export function propagateSpeakerProfile<T extends GroupTurn>(turns: readonly T[], activeId: string, options: PropagationOptions = {}): {
  turns: T[]; changed: number;
} {
  const { eligibleIds } = inspectSpeakerProfilePropagation(turns, activeId, options);
  const active = turns.find(turn => turn.id === activeId);
  if (!eligibleIds.size || !active) return { turns: [...turns], changed: 0 };
  const order = new Map([...turns].sort((a, b) => a.start - b.start).map((turn, i) => [turn.id, i]));
  return { changed: eligibleIds.size, turns: turns.map(turn => {
    if (!eligibleIds.has(turn.id)) return turn;
    return { ...turn, speakerRole: active.speakerRole, language: active.language, title: titleAfterProfileChange(
      turn.title, turn.speakerRole, turn.language, order.get(turn.id) ?? 0, active.speakerRole, active.language,
    ) };
  }) };
}

/** List only non-identifying source groups already recognized at import.
 * Sorting and counts refer to active cuts, not the original transcript. */
export function summarizeSourceSpeakerGroups(turns: readonly GroupTurn[]) {
  const groups = new Map<string, { id: string; count: number; pending: number }>();
  for (const turn of turns) {
    if (!turn.sourceSpeakerGroup) continue;
    const id = sourceSpeakerGroup(turn.sourceSpeakerGroup);
    if (!id) continue;
    const group = groups.get(id) ?? { id, count: 0, pending: 0 };
    group.count++;
    if (turn.speakerRole === 'unknown' || turn.language === 'unknown' ||
        studioEditorialProfile(turn.speakerRole)?.language !== turn.language) group.pending++;
    groups.set(id, group);
  }
  return [...groups.values()].sort((a, b) => a.id.localeCompare(b.id, 'es', { numeric: true }));
}
