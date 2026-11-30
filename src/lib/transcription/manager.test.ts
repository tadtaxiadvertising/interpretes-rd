// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createTranscriptionManager } from './manager';
import { TranscriptionError } from './groq';
const input = {audio: new Blob(['fixture']), filename: 'fixture.wav'};
function entry(id: string, approved = true) {
  return {adapter:{id, transcribeReserved:vi.fn().mockResolvedValue({text:id,segments:[]})}, freeTierConfirmed:approved, externalAudioApproved:approved};
}
describe('transcription provider manager', () => {
  it('uses explicit priority and reports the selected provider', async () => {
    const a = entry('groq'), b = entry('backup');
    const manager = createTranscriptionManager([a,b],['groq','backup']);
    expect(await manager.transcribe(input,12)).toEqual({text:'groq',segments:[],provider:'groq'});
    expect(b.adapter.transcribeReserved).not.toHaveBeenCalled();
    expect(manager.providerIds()).toEqual(['groq','backup']);
  });
  it('falls back only after local quota denial', async () => {
    const a = entry('groq'), b = entry('backup');
    a.adapter.transcribeReserved.mockRejectedValue(new TranscriptionError('local_quota_exhausted'));
    expect(await createTranscriptionManager([a,b],['groq','backup']).transcribe(input,12)).toMatchObject({provider:'backup'});
  });
  it.each(['quota_exhausted','quota_ledger_unavailable','provider_error','invalid_response'])('does not resend audio on %s', async code => {
    const a = entry('groq'), b = entry('backup');
    a.adapter.transcribeReserved.mockRejectedValue(new TranscriptionError(code));
    await expect(createTranscriptionManager([a,b],['groq','backup']).transcribe(input,12)).rejects.toMatchObject({code});
    expect(b.adapter.transcribeReserved).not.toHaveBeenCalled();
  });
  it('rejects unapproved providers and duplicated priority', () => {
    const a = entry('groq'), b = entry('backup',false);
    expect(() => createTranscriptionManager([a,b],['backup'])).toThrow('invalid_provider_priority');
    expect(() => createTranscriptionManager([a],['groq','groq'])).toThrow('invalid_provider_priority');
    expect(() => createTranscriptionManager([a,a],['groq'])).toThrow('invalid_provider_registry');
  });
  it('sanitizes unexpected provider failures and stops', async () => {
    const a = entry('groq'), b = entry('backup');
    a.adapter.transcribeReserved.mockRejectedValue(new Error('secret provider details'));
    await expect(createTranscriptionManager([a,b],['groq','backup']).transcribe(input,12)).rejects.toMatchObject({message:'provider_failure'});
    expect(b.adapter.transcribeReserved).not.toHaveBeenCalled();
  });
  it('reports all quotas exhausted without an unapproved fallback', async () => {
    const a = entry('groq');
    a.adapter.transcribeReserved.mockRejectedValue(new TranscriptionError('local_quota_exhausted'));
    await expect(createTranscriptionManager([a],['groq']).transcribe(input,12)).rejects.toMatchObject({code:'all_local_quotas_exhausted'});
  });
});
