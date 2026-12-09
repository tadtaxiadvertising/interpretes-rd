import type { Prisma } from '@prisma/client';
import { legacyRoleplayDraftReady } from './legacy-draft-readiness';

// Preserve the existing persisted-scenario predicate. The loaded-row check
// additionally rejects whitespace-only values, as the candidate server action
// already does. Neither check proves that the referenced audio is playable.
export function candidateRoleplayStartWhere(candidateId: number) {
  return { recruitmentCandidateId: candidateId, ...legacyRoleplayDraftReady } satisfies Prisma.RoleplaySessionWhereInput;
}

export function hasCandidateRoleplayStartAudio(scenarios: readonly { baseAudioUrl: string }[]): boolean {
  return Array.isArray(scenarios) && scenarios.length > 0 &&
    scenarios.every(scenario => typeof scenario?.baseAudioUrl === 'string' && scenario.baseAudioUrl.trim().length > 0);
}
