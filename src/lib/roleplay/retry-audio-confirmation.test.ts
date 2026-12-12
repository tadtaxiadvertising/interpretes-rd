import { describe, expect, it, vi } from 'vitest';
import { retryAudioConfirmation } from './retry-audio-confirmation';

describe('retryAudioConfirmation', () => {
  it('does not retry a successful reply', async () => {
    const result = { success: true };
    const confirm = vi.fn().mockResolvedValue(result);
    expect(await retryAudioConfirmation(confirm)).toBe(result);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('does not retry a resolved authorization or business refusal', async () => {
    const result = { success: false, error: 'Unauthorized' };
    const confirm = vi.fn().mockResolvedValue(result);
    expect(await retryAudioConfirmation(confirm)).toBe(result);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('retries exactly the same confirmation input after a rejected reply', async () => {
    const input = Object.freeze({ sessionId: 'session', scenarioId: 'scenario', sourceAudioPath: 'fixture.webm', durationSec: 3 });
    const result = { success: true, data: { newlyCreated: false } };
    const confirm = vi.fn().mockRejectedValueOnce(new Error('reply lost')).mockResolvedValueOnce(result);
    expect(await retryAudioConfirmation(() => confirm(input))).toBe(result);
    expect(confirm.mock.calls).toEqual([[input], [input]]);
    expect(confirm.mock.calls[0][0]).toBe(confirm.mock.calls[1][0]);
  });

  it('preserves a resolved refusal on the second call and stops', async () => {
    const result = { success: false, error: 'Session expired' };
    const confirm = vi.fn().mockRejectedValueOnce(new Error('reply lost')).mockResolvedValueOnce(result);
    expect(await retryAudioConfirmation(confirm)).toBe(result);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('fails closed with a recovery instruction after two rejected calls', async () => {
    const confirm = vi.fn().mockRejectedValue(new Error('private transport detail'));
    await expect(retryAudioConfirmation(confirm)).rejects.toThrow('Recarga la página para consultar su estado');
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});
