import { describe, expect, it } from 'vitest';
import { editorialNextStep, type EditorialNextStep } from './editorial-next-step';

const ready = { sourceReady: true, pendingTranscript: false, turnCount: 2, issueCount: 0, confirmedCount: 2 };

describe('editorial next step', () => {
  it.each([
    [{ sourceReady: false, pendingTranscript: true }, 'source'],
    [{ pendingTranscript: true, issueCount: 1 }, 'transcript'],
    [{ turnCount: 0, confirmedCount: 0 }, 'cuts'],
    [{ issueCount: 1 }, 'issues'],
    [{ confirmedCount: 0 }, 'confirm'],
    [{ confirmedCount: 1 }, 'confirm'],
    [{ confirmedCount: 3 }, 'confirm'],
    [{}, 'finish'],
  ] as const)('derives the recommendation from current state: %j', (patch, expected) => {
    expect(editorialNextStep({ ...ready, ...patch })).toBe(expected satisfies EditorialNextStep);
  });
});
