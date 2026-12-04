// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe,it,expect,vi } from 'vitest';
import { prepareGroupCreationIdentity,type GroupCreationIntent } from './group-creation-contract';
import { groupAudioBatchPath } from './group-audio-batch-path';
import { createGroupAudioStoragePort } from './group-audio-storage-port';

const origin='https://fixture.invalid';
const key='123e4567-e89b-42d3-a456-426614174000';
const token='123e4567-e89b-42d3-a456-426614174001';
function fixture(){
  const bytes=new Uint8Array([1,2,3,4]);
  const intent:GroupCreationIntent={recipientType:'selected-candidates',recipientIds:[1],projectPart:null,
    content:{requiresBilingualOpening:false,libraryFingerprint:null,scenarios:[{title:'Synthetic',durationLimitSec:60,scriptPrompt:null}],
      audios:[{mime:'audio/wav',sizeBytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}]}};
  const identity=prepareGroupCreationIdentity('ci-admin',key,intent);
  const input={identity,intent,claimToken:token,storageOrigin:origin};
  const config={origin,serviceRoleKey:'synthetic-server-key'};
  const request=vi.fn<typeof fetch>();
  const port=createGroupAudioStoragePort(config,input,request);
  return {bytes,input,config,request,port,path:groupAudioBatchPath(identity,token)+'/0.wav',signal:new AbortController().signal};
}
describe('experimental scoped Storage transport',()=>{
  it('uses only the canonical path, multipart upload, no upsert or redirects, and bounded signal',async()=>{
    const f=fixture();f.request.mockResolvedValueOnce(new Response('ok',{status:201}));
    await f.port.writeIfAbsent(f.path,f.bytes,'audio/wav',f.signal);
    expect(f.request).toHaveBeenCalledOnce();
    const [url,init]=f.request.mock.calls[0];
    expect(url).toBe(origin+'/storage/v1/object/roleplay-audio/'+f.path);
    expect(init).toMatchObject({method:'POST',redirect:'error',cache:'no-store',headers:{'x-upsert':'false',apikey:f.config.serviceRoleKey,Authorization:'Bearer '+f.config.serviceRoleKey}});
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const form=init?.body as FormData;
    expect(form.get('cacheControl')).toBe('0');
    const file=form.get('file') as Blob;
    expect(file.type).toBe('audio/wav');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(f.bytes);
    await expect(f.port.writeIfAbsent(f.path,f.bytes,'audio/wav',f.signal)).rejects.toThrow('GROUP_STORAGE_UNAVAILABLE');
    expect(f.request).toHaveBeenCalledOnce();
  });
  it('rejects foreign paths, invalid bytes, wrong MIME and cancelled calls before network I/O',async()=>{
    const f=fixture();
    for(const path of ['https://evil.invalid/audio.wav',f.path+'/../x',f.path.replace('/0.wav','/1.wav')]){
      await expect(f.port.read(path,f.signal)).rejects.toThrow('GROUP_STORAGE_UNAVAILABLE');
      await expect(f.port.writeIfAbsent(path,f.bytes,'audio/wav',f.signal)).rejects.toThrow('GROUP_STORAGE_UNAVAILABLE');
    }
    await expect(f.port.writeIfAbsent(f.path,new Uint8Array([4,3,2,1]),'audio/wav',f.signal)).rejects.toThrow();
    await expect(f.port.writeIfAbsent(f.path,f.bytes,'audio/mpeg',f.signal)).rejects.toThrow();
    const abort=new AbortController();abort.abort();
    await expect(f.port.read(f.path,abort.signal)).rejects.toThrow();
    await expect(f.port.writeIfAbsent(f.path,f.bytes,'audio/wav',abort.signal)).rejects.toThrow();
    expect(f.request).not.toHaveBeenCalled();
  });
  it('does not retry a duplicate or lost upload response and can still read separately',async()=>{
    for(const status of [409,500]){
      const f=fixture();f.request.mockResolvedValueOnce(new Response('private detail',{status}));
      await expect(f.port.writeIfAbsent(f.path,f.bytes,'audio/wav',f.signal)).rejects.toThrow(/^GROUP_STORAGE_UNAVAILABLE$/);
      await expect(f.port.writeIfAbsent(f.path,f.bytes,'audio/wav',f.signal)).rejects.toThrow();
      expect(f.request).toHaveBeenCalledOnce();
      f.request.mockResolvedValueOnce(new Response(f.bytes,{headers:{'content-length':'4'}}));
      const stream=await f.port.read(f.path,f.signal);
      expect(new Uint8Array(await new Response(stream).arrayBuffer())).toEqual(f.bytes);
      expect(f.request.mock.calls[1][0]).toBe(origin+'/storage/v1/object/authenticated/roleplay-audio/'+f.path);
      expect(f.request.mock.calls[1][1]).toMatchObject({method:'GET',redirect:'error',cache:'no-store',headers:{'Accept-Encoding':'identity'}});
    }
    const f=fixture();f.request.mockRejectedValueOnce(new Error('secret provider message'));
    await expect(f.port.writeIfAbsent(f.path,f.bytes,'audio/wav',f.signal)).rejects.toThrow(/^GROUP_STORAGE_UNAVAILABLE$/);
    await expect(f.port.writeIfAbsent(f.path,f.bytes,'audio/wav',f.signal)).rejects.toThrow();
    expect(f.request).toHaveBeenCalledOnce();
  });
  it('rejects response status, content-length and encoding mismatches',async()=>{
    const f=fixture();
    for(const response of [new Response('missing',{status:404}),new Response(f.bytes,{headers:{'content-length':'5'}}),
      new Response(f.bytes,{headers:{'content-encoding':'gzip'}}),new Response(f.bytes,{status:206})]){
      f.request.mockResolvedValueOnce(response);
      await expect(f.port.read(f.path,f.signal)).rejects.toThrow(/^GROUP_STORAGE_UNAVAILABLE$/);
    }
  });
  it('rejects mismatched or unsafe configuration before issuing requests',()=>{
    const f=fixture();
    for(const config of [{...f.config,origin:'http://fixture.invalid'},{...f.config,origin:'https://other.invalid'},
      {...f.config,origin:origin+'/path'},{...f.config,serviceRoleKey:'bad\nkey'},{...f.config,serviceRoleKey:''}]){
      expect(()=>createGroupAudioStoragePort(config,f.input,f.request)).toThrow('GROUP_STORAGE_UNAVAILABLE');
    }
    expect(f.request).not.toHaveBeenCalled();
  });
});
