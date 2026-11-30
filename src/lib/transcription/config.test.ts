// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { configuredTranscriptionProvider, transcriptionReadiness } from './config';
const env = {
  TRANSCRIPTION_ENABLED: 'true',
  TRANSCRIPTION_FREE_ONLY: 'true',
  GROQ_FREE_TIER_CONFIRMED: 'true',
  GROQ_EXTERNAL_AUDIO_APPROVED: 'true',
  GROQ_API_KEY: 'private-test-key',
};
const input = {audio: new Blob(['fixture']), filename: 'fixture.wav'};
describe('transcription readiness', () => {
  it('defaults to disabled', () => expect(transcriptionReadiness({})).toEqual({ready:false,reason:'disabled'}));
  it('requires an explicit free tier confirmation', () => expect(transcriptionReadiness({...env,GROQ_FREE_TIER_CONFIRMED:'false'})).toEqual({ready:false,reason:'free_tier_unconfirmed'}));
  it('requires approval for external audio processing', () => expect(transcriptionReadiness({...env,GROQ_EXTERNAL_AUDIO_APPROVED:'false'})).toEqual({ready:false,reason:'external_processing_unapproved'}));
  it('does not disclose credentials', () => expect(transcriptionReadiness(env)).toEqual({ready:true,provider:'groq',model:'whisper-large-v3-turbo'}));
  it('does not allow a request without reservation', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const reserve = vi.fn().mockResolvedValue(true);
    const provider = configuredTranscriptionProvider({reserve},env,fetcher);
    await expect(provider.transcribe(input)).rejects.toMatchObject({code:'quota_reservation_required'});
    expect(fetcher).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
  });
  it('blocks when quota is unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const reserve = vi.fn().mockResolvedValue(false);
    const provider = configuredTranscriptionProvider({reserve},env,fetcher);
    await expect(provider.transcribeReserved(input,2)).rejects.toMatchObject({code:'local_quota_exhausted'});
    expect(reserve).toHaveBeenCalledWith({provider:'groq',audioSeconds:10});
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('reserves before sending audio', async () => {
    const reserve = vi.fn().mockResolvedValue(true);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({text:'test'})));
    const provider = configuredTranscriptionProvider({reserve},env,fetcher);
    expect(await provider.transcribeReserved(input,12.1)).toEqual({text:'test',segments:[]});
    expect(reserve).toHaveBeenCalledWith({provider:'groq',audioSeconds:13});
    expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(fetcher.mock.invocationCallOrder[0]);
  });
});
