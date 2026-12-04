// @vitest-environment node
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { describe,it,expect,vi } from 'vitest';
import { prepareGroupCreationIdentity,type GroupCreationIntent } from './group-creation-contract';
import { groupAudioBatchPath } from './group-audio-batch-path';
import { recoverGroupAudioSlot,writeGroupAudioSlotOnce } from './group-audio-write-fence';

const key='123e4567-e89b-42d3-a456-426614174000';
const token='123e4567-e89b-42d3-a456-426614174001';
function wav(){
  const b=Buffer.alloc(16044);
  b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
  b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);
  b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(16000,40);
  return new Uint8Array(b);
}
function fixture(){
  const source=wav();
  const digest=createHash('sha256').update(source).digest('hex');
  const intent:GroupCreationIntent={recipientType:'selected-candidates',recipientIds:[1,2],projectPart:null,
    content:{requiresBilingualOpening:false,libraryFingerprint:null,
      scenarios:[{title:'Synthetic',durationLimitSec:60,scriptPrompt:null}],
      audios:[{mime:'audio/wav',sizeBytes:source.length,sha256:digest}]}};
  const identity=prepareGroupCreationIdentity('ci-admin',key,intent);
  const input={identity,intent,claimToken:token,storageOrigin:'https://fixture.invalid'};
  let claimed=false;
  const query=vi.fn(async (strings:TemplateStringsArray,..._values:unknown[])=>{
    if(strings.join('').includes('INSERT INTO')){
      if(claimed) return [];
      claimed=true;return [{order:0}];
    }
    return claimed?[{order:0}]:[];
  });
  const db={$queryRaw:query,$transaction:vi.fn()} as unknown as Pick<PrismaClient,'$queryRaw'|'$transaction'>;
  let stored:Uint8Array|undefined;
  const write=vi.fn(async (_path:string,bytes:Uint8Array,_mime:string,_signal:AbortSignal)=>{
    stored=new Uint8Array(bytes);
    throw new Error('Synthetic lost acknowledgement');
  });
  const read=vi.fn(async (_path:string,_signal:AbortSignal)=>{
    if(!stored) throw new Error('Missing object');
    return new Response(new Uint8Array(stored)).body!;
  });
  const port={writeIfAbsent:write,read};
  const path=groupAudioBatchPath(identity,token)+'/0.wav';
  return {source,input,db,query,port,write,read,path,setStored:(value:Uint8Array)=>{stored=value;}};
}
describe('experimental permanent group audio write fence',()=>{
  it('recovers lost acknowledgement by decoding real bytes; subsequent call never writes again',async()=>{
    const f=fixture();
    const result=await writeGroupAudioSlotOnce(f.db,f.port,f.input,0,f.source);
    expect(result).toMatchObject({path:f.path,sha256:f.input.intent.content.audios[0].sha256});
    expect(await writeGroupAudioSlotOnce(f.db,f.port,f.input,0,f.source)).toEqual(result);
    expect(f.write).toHaveBeenCalledExactlyOnceWith(f.path,expect.any(Uint8Array),'audio/wav',expect.any(AbortSignal));
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(f.query.mock.invocationCallOrder[0]).toBeLessThan(f.write.mock.invocationCallOrder[0]);
    expect(f.query.mock.calls[0][0].join('')).toContain('ON CONFLICT (actor_user_id,request_key,slot_order) DO NOTHING');
    expect(f.query.mock.calls[0]).toContain(token);
  },60_000);
  it('never recycles a claim when the first provider attempt fails before storing bytes',async()=>{
    const f=fixture();f.write.mockRejectedValueOnce(new Error('Synthetic interrupted transfer'));
    for(let i=0;i<2;i++) await expect(writeGroupAudioSlotOnce(f.db,f.port,f.input,0,f.source)).rejects.toMatchObject({code:'AUDIO_UNVERIFIED'});
    expect(f.write).toHaveBeenCalledOnce();
    expect(f.read).toHaveBeenCalledTimes(2);
    const corrupt=f.source.slice();corrupt[44]=1;f.setStored(corrupt);
    await expect(writeGroupAudioSlotOnce(f.db,f.port,f.input,0,f.source)).rejects.toMatchObject({code:'AUDIO_UNVERIFIED'});
    expect(f.write).toHaveBeenCalledOnce();
  },60_000);
  it('rejects invalid slot, bytes or changed identity before touching the ledger',async()=>{
    const f=fixture();const corrupt=f.source.slice();corrupt[44]=1;
    await expect(writeGroupAudioSlotOnce(f.db,f.port,f.input,0,corrupt)).rejects.toMatchObject({code:'INVALID_REQUEST'});
    await expect(writeGroupAudioSlotOnce(f.db,f.port,f.input,1,f.source)).rejects.toMatchObject({code:'INVALID_REQUEST'});
    await expect(writeGroupAudioSlotOnce(f.db,f.port,{...f.input,identity:{...f.input.identity,recipientIds:[1]}},0,f.source)).rejects.toMatchObject({code:'INVALID_REQUEST'});
    expect(f.query).not.toHaveBeenCalled();expect(f.write).not.toHaveBeenCalled();expect(f.read).not.toHaveBeenCalled();
  });
  it('fails closed on uncertain commit, missing claim or mismatched existing claim',async()=>{
    for(const response of ['error','missing','wrong'] as const){
      const f=fixture();
      if(response==='error') f.query.mockRejectedValueOnce(new Error('private DB error'));
      else f.query.mockResolvedValueOnce([]).mockResolvedValueOnce(response==='missing'?[]:[{order:1}]);
      await expect(writeGroupAudioSlotOnce(f.db,f.port,f.input,0,f.source)).rejects.toMatchObject({code:'WRITE_CLAIM_UNAVAILABLE'});
      expect(f.write).not.toHaveBeenCalled();expect(f.read).not.toHaveBeenCalled();
    }
  });
  it('recovers an existing audio fence without original source or write capability',async()=>{
    const f=fixture();
    const verified=await writeGroupAudioSlotOnce(f.db,f.port,f.input,0,f.source);
    f.query.mockClear();f.write.mockClear();f.read.mockClear();
    expect(await recoverGroupAudioSlot(f.db,{read:f.read},f.input,0)).toEqual(verified);
    expect(f.query).toHaveBeenCalledOnce();
    expect(f.query.mock.calls[0][0].join('')).toContain('SELECT w.slot_order');
    expect(f.query.mock.calls[0][0].join('')).not.toContain('INSERT');
    expect(f.write).not.toHaveBeenCalled();
    expect(f.read).toHaveBeenCalledOnce();
  },60_000);
  it('does not create a fence or read Storage during recovery of an unknown slot',async()=>{
    const f=fixture();
    await expect(recoverGroupAudioSlot(f.db,{read:f.read},f.input,0)).rejects.toMatchObject({code:'WRITE_CLAIM_UNAVAILABLE'});
    expect(f.query).toHaveBeenCalledOnce();
    expect(f.query.mock.calls[0][0].join('')).not.toContain('INSERT');
    expect(f.read).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
  });
  it('cancellation after claiming leaves a permanent fence and no write',async()=>{
    const f=fixture();const controller=new AbortController();
    f.query.mockImplementationOnce(async()=>{controller.abort();return [{order:0}];});
    await expect(writeGroupAudioSlotOnce(f.db,f.port,f.input,0,f.source,controller.signal)).rejects.toMatchObject({code:'AUDIO_UNVERIFIED'});
    expect(f.query).toHaveBeenCalledOnce();expect(f.write).not.toHaveBeenCalled();expect(f.read).not.toHaveBeenCalled();
  });
});
