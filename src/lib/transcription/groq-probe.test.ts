// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { probeGroqModels } from './groq-probe';
const key='gsk_fixture_secret_123456';
describe('Groq metadata probe',()=>{
  it('uses only GET on fixed endpoint and returns approved active model IDs',async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({object:'list',data:[{id:'whisper-large-v3-turbo',active:true},{id:'whisper-large-v3',active:false},{id:'openai/gpt-oss-20b'},{id:'private-model'}]})));
    expect(await probeGroqModels(key,fetcher)).toEqual({status:'accepted',models:['whisper-large-v3-turbo','openai/gpt-oss-20b']});
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][0]).toBe('https://api.groq.com/openai/v1/models');
    expect(fetcher.mock.calls[0][1]).toMatchObject({method:'GET',redirect:'error',cache:'no-store'});
    expect(fetcher.mock.calls[0][1]?.body).toBeUndefined();
  });
  it.each([[401,'invalid_credential'],[403,'forbidden'],[429,'rate_limited'],[500,'unavailable']] as const)('sanitizes HTTP %s',async(status,expected)=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(new Response(key,{status}));
    expect(await probeGroqModels(key,fetcher)).toEqual({status:expected});
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('does not send malformed credentials',async()=>{
    const fetcher=vi.fn<typeof fetch>();
    expect(await probeGroqModels('bad',fetcher)).toEqual({status:'invalid_credential'});
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('rejects oversized and malformed provider responses',async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('x'.repeat(256001))).mockResolvedValueOnce(new Response('{"data":[]}'));
    expect(await probeGroqModels(key,fetcher)).toEqual({status:'invalid_response'});
    expect(await probeGroqModels(key,fetcher)).toEqual({status:'invalid_response'});
  });
  it('redacts unexpected transport failures',async()=>{
    const fetcher=vi.fn<typeof fetch>().mockRejectedValue(new Error(key));
    expect(await probeGroqModels(key,fetcher)).toEqual({status:'unavailable'});
  });
});
