// @vitest-environment node
import {describe,expect,it,vi} from 'vitest';
import type {PoolClient} from 'pg';
import {cleanupExpiredStudioSource} from './studio-source-cleanup';
import {STUDIO_TRANSCRIPTION_BUCKET,STUDIO_SOURCE_MAX_BYTES,studioSourcePath} from './studio-source-contract';
const source={id:'11111111-1111-4111-8111-111111111111',format:'wav' as const,byte_count:4,sha256:'a'.repeat(64)};
const path=studioSourcePath(source);
const env={TRANSCRIPTION_STORAGE_CLEANUP_ENABLED:'true',TRANSCRIPTION_STORAGE_MAINTENANCE:'true',TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED:'false',TRANSCRIPTION_PRIVATE_SOURCE_ENABLED:'false',TRANSCRIPTION_ENABLED:'false',TRANSCRIPTION_WORKER_ENABLED:'false',TRANSCRIPTION_STUDIO_PILOT_ENABLED:'false',TRANSCRIPTION_TEXT_ENABLED:'false'};
function setup(present=true,absent=true){
  const query=vi.fn(async(sql:string)=>{
    if(sql.includes('SELECT s.id'))return {rows:[source]};
    if(sql.includes(' AS present'))return {rows:[{present}]};
    if(sql.includes(' AS absent'))return {rows:[{absent}]};
    return {rows:[],rowCount:1};
  });
  const getBucket=vi.fn().mockResolvedValue({data:{id:STUDIO_TRANSCRIPTION_BUCKET,name:STUDIO_TRANSCRIPTION_BUCKET,public:false,file_size_limit:STUDIO_SOURCE_MAX_BYTES,allowed_mime_types:['audio/mpeg','audio/wav','audio/flac','audio/ogg','audio/webm','audio/mp4']},error:null});
  const remove=vi.fn().mockResolvedValue({data:[{name:path}],error:null});
  return {db:{query} as unknown as Pick<PoolClient,'query'>,storage:{getBucket,from:vi.fn(()=>({remove}))},query,remove};
}
describe('Studio source cleanup',()=>{
  it('previews without deleting',async()=>{
    const s=setup();
    expect(await cleanupExpiredStudioSource(s.db,s.storage)).toEqual({eligible:1,released:0,bytes:4});
    expect(s.remove).not.toHaveBeenCalled();
  });
  it('requires explicit maintenance and disabled processing',async()=>{
    const s=setup();
    await expect(cleanupExpiredStudioSource(s.db,s.storage,true,{...env,TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED:'true'})).rejects.toThrow('cleanup_blocked');
    expect(s.query).not.toHaveBeenCalled();
  });
  it('releases only after confirmed exact object removal and metadata absence',async()=>{
    const s=setup();
    expect(await cleanupExpiredStudioSource(s.db,s.storage,true,env)).toEqual({eligible:1,released:1,bytes:4});
    expect(s.remove).toHaveBeenCalledWith([path]);
    expect(s.query.mock.calls.some(([sql])=>sql.includes("SET status='REVOKED',released_at="))).toBe(true);
    expect(s.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
  });
  it.each([[false,true],[true,false]])('retains reservation when absence cannot be established (%s,%s)',async(present,absent)=>{
    const s=setup(present,absent);
    await expect(cleanupExpiredStudioSource(s.db,s.storage,true,env)).rejects.toThrow('cleanup_unconfirmed');
    expect(s.query.mock.calls.some(([sql])=>sql.includes("SET status='REVOKED'"))).toBe(false);
    expect(s.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
    if(!present)expect(s.remove).not.toHaveBeenCalled();
  });
  it('does not release if the deletion result is uncertain',async()=>{
    const s=setup();s.remove.mockResolvedValue({data:[],error:null});
    await expect(cleanupExpiredStudioSource(s.db,s.storage,true,env)).rejects.toThrow('cleanup_unconfirmed');
    expect(s.query.mock.calls.some(([sql])=>sql.includes("SET status='REVOKED'"))).toBe(false);
  });
});
