// @vitest-environment node
import { describe,expect,it,vi } from 'vitest';
import type {Pool,PoolClient} from 'pg';
import {createFragmentLedger} from './fragment-ledger';
const id='44444444-4444-4444-8444-444444444444';
const token='55555555-5555-4555-8555-555555555555';
const digest='b'.repeat(64);
const batch={id,total_samples:960000,chunk_count:2,pcm_sha256:digest,model:'whisper-large-v3-turbo',language:'auto'};
const first={chunk_index:0,start_sample:0,end_sample:480000,status:'COMPLETED',result:{text:'Sí',segments:[{start:0,end:1,text:'Sí'}]}};
const second={chunk_index:1,start_sample:480000,end_sample:960000,status:'COMPLETED',result:{text:'Sí',segments:[{start:0,end:1,text:'Sí'}]}};
function db(options:{status?:string;rows?:unknown[];leaseExists?:boolean}={}){
  const query=vi.fn(async(sql:string,params?:unknown[])=>{
    void params;
    if(sql.includes('FROM transcription_private.batches WHERE id='))return {rows:[batch]};
    if(sql.includes('AND status<>'))return {rows:[{...second,status:options.status??'PENDING',ready:true}]};
    if(sql.includes('SELECT start_sample,end_sample'))return {rows:options.leaseExists===false?[]:[second]};
    if(sql.includes('SELECT chunk_index,start_sample,end_sample,status,result'))return {rows:options.rows??[first,second]};
    return {rows:[],rowCount:1};
  });
  const release=vi.fn();
  const connect=vi.fn(async()=>({query,release}) as unknown as PoolClient);
  return {pool:{query,connect} as unknown as Pick<Pool,'query'|'connect'>,query,release};
}
describe('persistent fragment ledger',()=>{
  it('claims only the next unfinished fragment and commits before returning',async()=>{
    const d=db();
    expect(await createFragmentLedger(d.pool).claim(id,digest)).toMatchObject({batchId:id,index:1,startSample:480000,endSample:960000,model:batch.model});
    expect(d.query.mock.calls.some(([sql])=>sql.includes('FOR UPDATE'))).toBe(true);
    expect(d.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
  });
  it('rejects changed normalized PCM before claiming',async()=>{
    const d=db();
    await expect(createFragmentLedger(d.pool).claim(id,'c'.repeat(64))).rejects.toMatchObject({code:'pcm_revision_changed'});
    expect(d.query.mock.calls.some(([sql])=>sql.includes("SET status='PROCESSING'"))).toBe(false);
    expect(d.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
  it('blocks an uncertain or active fragment instead of skipping ahead',async()=>{
    for(const status of ['REVIEW_REQUIRED','PROCESSING']){
      const d=db({status});
      expect(await createFragmentLedger(d.pool).claim(id,digest)).toBeNull();
      expect(d.query.mock.calls.some(([sql])=>sql.includes("SET status='PROCESSING'"))).toBe(false);
    }
  });
  it('rejects completion with a stale lease',async()=>{
    const d=db({leaseExists:false});
    expect(await createFragmentLedger(d.pool).complete({batchId:id,index:1,token},second.result,'groq')).toBe(false);
    expect(d.query.mock.calls.some(([sql])=>sql.includes("SET status='COMPLETED'"))).toBe(false);
  });
  it('reconstructs completed results without a provider call',async()=>{
    expect(await createFragmentLedger(db().pool).reconstruct(id)).toEqual({text:'Sí\nSí',segments:[{start:0,end:1,text:'Sí'},{start:30,end:31,text:'Sí'}],reviewBoundaries:[30]});
    expect(await createFragmentLedger(db({rows:[first,{...second,status:'WAITING_QUOTA',result:null}]}).pool).reconstruct(id)).toBeNull();
  });
});
