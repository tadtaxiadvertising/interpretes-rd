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
  it('requests word and segment timestamps only for precise Studio turns', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      text:'Hello. Hola.',segments:[{start:0,end:2,text:'Hello. Hola.'}],
      words:[{word:'Hello.',start:0,end:0.4},{word:'Hola.',start:1.2,end:1.8}],
    })));
    const result = await createGroqProvider({apiKey:'test',fetcher}).transcribe({audio,filename:'test.wav',preciseTurns:true});
    expect((fetcher.mock.calls[0][1]?.body as FormData).getAll('timestamp_granularities[]')).toEqual(['segment','word']);
    expect(result.segments).toEqual([{start:0,end:0.4,text:'Hello.'},{start:1.2,end:2,text:'Hola.'}]);
    expect(fetcher).toHaveBeenCalledOnce();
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
  it('filters blank and zero-millisecond Whisper segments', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      text:'Hola',
      segments:[{start:0,end:0,text:'x'},{start:0.1,end:0.5,text:'   '},{start:0.5,end:1.2,text:'Hola'}],
    })));
    const result = await createGroqProvider({apiKey:'test',fetcher}).transcribe({audio,filename:'test.wav'});
    expect(result.segments).toEqual([{start:0.5,end:1.2,text:'Hola'}]);
  });
});
