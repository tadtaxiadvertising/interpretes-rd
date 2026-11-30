// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { createGroqProvider } from './groq';
const audio = new Blob(['fixture'], { type: 'audio/wav' });
describe('Groq provider', () => {
  it('normalizes transcript and sends multipart audio', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({text:'Hola',segments:[{start:0,end:1,text:'Hola'}]})));
    const provider = createGroqProvider({apiKey:'test',fetcher});
    expect(await provider.transcribe({audio,filename:'test.wav',language:'es'})).toEqual({text:'Hola',segments:[{start:0,end:1,text:'Hola'}]});
    const [url,init] = fetcher.mock.calls[0];
    expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect((init?.body as FormData).get('model')).toBe('whisper-large-v3-turbo');
  });
  it('stops on quota exhaustion', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null,{status:429}));
    await expect(createGroqProvider({apiKey:'test',fetcher}).transcribe({audio,filename:'test.wav'})).rejects.toMatchObject({code:'quota_exhausted',status:429});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects missing credentials before network access', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(createGroqProvider({apiKey:'',fetcher}).transcribe({audio,filename:'test.wav'})).rejects.toMatchObject({code:'missing_credentials'});
    expect(fetcher).not.toHaveBeenCalled();
  });
});
