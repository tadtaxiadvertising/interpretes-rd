// @vitest-environment node
import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import type {Pool,PoolClient} from 'pg';
import {uploadPrivateStudioSource,readStudioStorageBudget} from './private-source-upload';
import {STUDIO_TRANSCRIPTION_BUCKET,STUDIO_SOURCE_MAX_BYTES} from './private-source';

const id='11111111-1111-4111-8111-111111111111';
const bytes=new Uint8Array([1,2,3,4]);
const sha256=createHash('sha256').update(bytes).digest('hex');
const path='synthetic/'+id+'/'+sha256+'.wav';
const actor={userId:'admin-fixture',role:'admin'};
const input={id,audio:new Blob([bytes]),format:'wav' as const,syntheticConfirmed:true};
const origin='https://project.example.test';
const env={TRANSCRIPTION_PRIVATE_SOURCE_ENABLED:'true',TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED:'true',TRANSCRIPTION_STORAGE_APPROVED:'true',TRANSCRIPTION_STORAGE_BUDGET_BYTES:'1048576'};
function setup(){
  const order:string[]=[];
  const txQuery=vi.fn(async(sql:string,params?:unknown[])=>{
    void params;order.push(sql.trim().startsWith('INSERT')?'reserve':sql);
    return {rowCount:1,rows:[]};
  });
  const query=vi.fn().mockResolvedValueOnce({rows:[{id,format:'wav',byte_count:4,sha256}]}).mockResolvedValueOnce({rowCount:1}).mockImplementationOnce(async()=>{order.push('publish');return {rowCount:1};}).mockImplementationOnce(async()=>{order.push('enqueue');return {rows:[{id:'job-fixture'}],rowCount:1};});
  const connect=vi.fn(async()=>({query:txQuery,release:vi.fn()}) as unknown as PoolClient);
  const db={query,connect} as unknown as Pick<Pool,'connect'|'query'>;
  const upload=vi.fn(async()=>{order.push('upload');return {data:{path},error:null};});
  const createSignedUrl=vi.fn().mockResolvedValue({data:{signedUrl:origin+'/storage/v1/object/sign/'+STUDIO_TRANSCRIPTION_BUCKET+'/'+path+'?token=fixture'},error:null});
  const getBucket=vi.fn().mockResolvedValue({data:{id:STUDIO_TRANSCRIPTION_BUCKET,name:STUDIO_TRANSCRIPTION_BUCKET,public:false,file_size_limit:STUDIO_SOURCE_MAX_BYTES,allowed_mime_types:['audio/mpeg','audio/wav','audio/flac','audio/ogg','audio/webm','audio/mp4']},error:null});
  const storage={getBucket,from:vi.fn(()=>({upload,createSignedUrl}))};
  const fetcher=vi.fn<typeof fetch>().mockImplementation(async()=>{order.push('readback');return new Response(bytes);});
  return {db,storage,query,txQuery,connect,upload,fetcher,order};
}
describe('private Studio upload reservation',()=>{
  it('requires confirmed bounded storage budget',()=>{
    expect(()=>readStudioStorageBudget({})).toThrow('storage_budget_unconfirmed');
    expect(()=>readStudioStorageBudget({...env,TRANSCRIPTION_STORAGE_BUDGET_BYTES:'134217729'})).toThrow('storage_budget_unconfirmed');
    expect(readStudioStorageBudget(env)).toBe(1048576);
  });
  it('reserves shared capacity before non-overwriting upload and verifies bytes before publishing',async()=>{
    const s=setup();
    expect(await uploadPrivateStudioSource(s.db,s.storage,origin,actor,input,env,undefined,s.fetcher)).toEqual({id,status:'READY'});
    expect(s.order.indexOf('COMMIT')).toBeLessThan(s.order.indexOf('upload'));
    expect(s.order.indexOf('readback')).toBeLessThan(s.order.indexOf('publish'));
    expect(s.upload).toHaveBeenCalledWith(path,input.audio,{upsert:false,contentType:'audio/wav',cacheControl:'0'});
    const reservation=s.txQuery.mock.calls.find(([sql])=>sql.includes('INSERT INTO'))!;
    expect(reservation[0]).toContain('SUM(byte_count)');
    expect(reservation[0]).not.toContain("WHERE status=");
    expect(reservation[1]).toEqual([id,actor.userId,'wav',4,sha256,1048576,8]);
    expect(s.query.mock.calls[0][1]).toEqual([id,actor.userId,'STAGED']);
    expect(s.query).toHaveBeenCalledTimes(4);
    const enqueue=s.query.mock.calls[3];
    expect(enqueue[0]).toContain('INSERT INTO transcription_private.jobs');
    expect((enqueue[1] as unknown[]).slice(1)).toEqual(['audio_studio',id,sha256]);
    expect(s.order.indexOf('publish')).toBeLessThan(s.order.indexOf('enqueue'));
  });
  it('blocks missing consent before database or storage access',async()=>{
    const s=setup();
    await expect(uploadPrivateStudioSource(s.db,s.storage,origin,actor,{...input,syntheticConfirmed:false},env)).rejects.toMatchObject({code:'studio_upload_blocked'});
    expect(s.connect).not.toHaveBeenCalled();expect(s.storage.getBucket).not.toHaveBeenCalled();
  });
  it('denies exhausted budget or duplicate reservation before uploading',async()=>{
    const s=setup();
    s.txQuery.mockImplementation(async(sql)=>({rowCount:sql.includes('INSERT INTO')?0:1,rows:[]}));
    await expect(uploadPrivateStudioSource(s.db,s.storage,origin,actor,input,env)).rejects.toMatchObject({code:'storage_reservation_denied'});
    expect(s.upload).not.toHaveBeenCalled();
    expect(s.txQuery.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
  it('preserves reservation on uncertain storage outcome or failed readback',async()=>{
    const s=setup();s.upload.mockRejectedValue(new Error('private provider detail'));
    await expect(uploadPrivateStudioSource(s.db,s.storage,origin,actor,input,env,undefined,s.fetcher)).rejects.toMatchObject({code:'studio_upload_unconfirmed'});
    expect(s.query).not.toHaveBeenCalled();
    expect(s.order).toContain('COMMIT');
    const t=setup();t.fetcher.mockResolvedValue(new Response(new Uint8Array([1,2,3,5])));
    await expect(uploadPrivateStudioSource(t.db,t.storage,origin,actor,input,env,undefined,t.fetcher)).rejects.toMatchObject({code:'studio_upload_unconfirmed'});
    expect(t.query).toHaveBeenCalledTimes(1);
    expect(t.order).not.toContain('publish');
  });
});
