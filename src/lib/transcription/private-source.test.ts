// @vitest-environment node
import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import type {Pool} from 'pg';
import {loadPrivateStudioSource,STUDIO_TRANSCRIPTION_BUCKET,STUDIO_SOURCE_MAX_BYTES} from './private-source';

const id='11111111-1111-4111-8111-111111111111';
const actor={userId:'admin-fixture',role:'admin'};
const env={TRANSCRIPTION_PRIVATE_SOURCE_ENABLED:'true'};
const origin='https://project.example.test';
const bytes=new Uint8Array([1,2,3,4]);
const sha256=createHash('sha256').update(bytes).digest('hex');
const source={id,format:'wav',byte_count:bytes.length,sha256};
const bucket={id:STUDIO_TRANSCRIPTION_BUCKET,name:STUDIO_TRANSCRIPTION_BUCKET,public:false,file_size_limit:STUDIO_SOURCE_MAX_BYTES,allowed_mime_types:['audio/mpeg','audio/wav','audio/flac','audio/ogg','audio/webm','audio/mp4']};
function setup(){
  const query=vi.fn().mockResolvedValueOnce({rows:[source]}).mockResolvedValueOnce({rowCount:1});
  const getBucket=vi.fn().mockResolvedValue({data:bucket,error:null});
  const createSignedUrl=vi.fn().mockResolvedValue({data:{signedUrl:origin+'/storage/v1/object/sign/'+STUDIO_TRANSCRIPTION_BUCKET+'/synthetic/'+id+'/'+sha256+'.wav?token=fixture'},error:null});
  const from=vi.fn(()=>({createSignedUrl}));
  const fetcher=vi.fn<typeof fetch>().mockResolvedValue(new Response(bytes,{headers:{'content-length':'4'}}));
  const db={query} as unknown as Pick<Pool,'query'>;
  return {query,getBucket,createSignedUrl,from,fetcher,db,storage:{getBucket,from}};
}
describe('private Studio source',()=>{
  it('loads only an owned, current synthetic object and verifies bytes',async()=>{
    const s=setup();
    const loaded=await loadPrivateStudioSource(s.db,s.storage,origin,actor,id,env,undefined,s.fetcher);
    expect(loaded.sha256).toBe(sha256);
    expect([...new Uint8Array(await loaded.audio.arrayBuffer())]).toEqual([...bytes]);
    expect(s.query.mock.calls[0][1]).toEqual([id,actor.userId,'READY']);
    expect(s.query.mock.calls[0][0]).toContain('status=$3');
    expect(s.query.mock.calls[1][0]).toContain('expires_at>statement_timestamp()');
    expect(s.createSignedUrl).toHaveBeenCalledWith('synthetic/'+id+'/'+sha256+'.wav',120);
    expect(s.fetcher.mock.calls[0][1]).toMatchObject({redirect:'error',cache:'no-store'});
  });
  it('rejects disabled and unauthorized access before database or storage calls',async()=>{
    const s=setup();
    await expect(loadPrivateStudioSource(s.db,s.storage,origin,actor,id,{},undefined,s.fetcher)).rejects.toMatchObject({code:'studio_source_unavailable'});
    await expect(loadPrivateStudioSource(s.db,s.storage,origin,{...actor,role:'candidate'},id,env,undefined,s.fetcher)).rejects.toMatchObject({code:'studio_source_unavailable'});
    expect(s.query).not.toHaveBeenCalled();
    expect(s.getBucket).not.toHaveBeenCalled();
  });
  it('rejects missing owner-scoped manifest without signing',async()=>{
    const s=setup();s.query.mockReset().mockResolvedValue({rows:[]});
    await expect(loadPrivateStudioSource(s.db,s.storage,origin,actor,id,env,undefined,s.fetcher)).rejects.toMatchObject({code:'studio_source_unavailable'});
    expect(s.createSignedUrl).not.toHaveBeenCalled();
  });
  it('rejects public buckets and unexpected signed URL origins',async()=>{
    const s=setup();s.getBucket.mockResolvedValue({data:{...bucket,public:true},error:null});
    await expect(loadPrivateStudioSource(s.db,s.storage,origin,actor,id,env,undefined,s.fetcher)).rejects.toMatchObject({code:'studio_source_unavailable'});
    expect(s.createSignedUrl).not.toHaveBeenCalled();
    const t=setup();t.createSignedUrl.mockResolvedValue({data:{signedUrl:'https://other.example.test/?token=fixture'},error:null});
    await expect(loadPrivateStudioSource(t.db,t.storage,origin,actor,id,env,undefined,t.fetcher)).rejects.toMatchObject({code:'studio_source_unavailable'});
    expect(t.fetcher).not.toHaveBeenCalled();
  });
  it('rejects changed or oversized bytes and revocation during download',async()=>{
    for(const replacement of [new Uint8Array([1,2,3,5]),new Uint8Array(5)]){
      const s=setup();s.fetcher.mockResolvedValue(new Response(replacement));
      await expect(loadPrivateStudioSource(s.db,s.storage,origin,actor,id,env,undefined,s.fetcher)).rejects.toMatchObject({code:'studio_source_unavailable'});
      expect(s.query).toHaveBeenCalledTimes(1);
    }
    const s=setup();s.query.mockReset().mockResolvedValueOnce({rows:[source]}).mockResolvedValueOnce({rowCount:0});
    await expect(loadPrivateStudioSource(s.db,s.storage,origin,actor,id,env,undefined,s.fetcher)).rejects.toMatchObject({code:'studio_source_unavailable'});
  });
});
