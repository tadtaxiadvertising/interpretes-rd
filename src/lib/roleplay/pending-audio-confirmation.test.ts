import { describe, expect, it } from 'vitest';
import { findPendingAudioConfirmation, type PendingAudioConfirmation } from './pending-audio-confirmation';

const blob = new Blob(['fixture'], { type: 'audio/webm' });
const pending: PendingAudioConfirmation = Object.freeze({
  sessionId: 'session', scenarioId: 'scenario', userId: 'user', blob,
  path: 'fixture.webm', durationSec: 3,
});
describe('findPendingAudioConfirmation', () => {
  it('returns the exact acknowledged upload for the same recording', () => {
    expect(findPendingAudioConfirmation(pending, 'session', 'scenario', 'user', blob, 3)).toBe(pending);
  });
  it('does not reuse another identity, session or scenario', () => {
    expect(findPendingAudioConfirmation(pending, 'other', 'scenario', 'user', blob, 3)).toBeNull();
    expect(findPendingAudioConfirmation(pending, 'session', 'other', 'user', blob, 3)).toBeNull();
    expect(findPendingAudioConfirmation(pending, 'session', 'scenario', 'other', blob, 3)).toBeNull();
    expect(findPendingAudioConfirmation(pending, 'session', 'scenario', null, blob, 3)).toBeNull();
  });
  it('refuses to substitute even an equal-sized new blob or a different duration', () => {
    expect(() => findPendingAudioConfirmation(pending, 'session', 'scenario', 'user', new Blob(['fixture']), 3)).toThrow('pendiente de confirmación');
    expect(() => findPendingAudioConfirmation(pending, 'session', 'scenario', 'user', blob, 4)).toThrow('pendiente de confirmación');
  });
  it('allows an initial upload when no acknowledged attempt exists', () => {
    expect(findPendingAudioConfirmation(null, 'session', 'scenario', 'user', blob, 3)).toBeNull();
  });
});
