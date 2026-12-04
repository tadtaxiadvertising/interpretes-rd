// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe,it,expect,vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { prepareGroupCreationIdentity,type GroupCreationIntent } from './group-creation-contract';
import { groupAudioBatchPath } from './group-audio-batch-path';
import { verifyGroupAudioBatch,prepareVerifiedGroupPublication } from './group-audio-verification';

const key='123e4567-e89b-42d3-a456-426614174000';
const token='123e4567-e89b-42d3-a456-426614174001';
const origin='https://fixture.invalid';
function wav(){
  const b=Buffer.alloc(16044);
  b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
  b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);
  b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(16000,40);
  return b;
}
function fixture(bytes=wav()){
  const digest=createHash('sha256').update(bytes).digest('hex');
  const intent:GroupCreationIntent={recipientType:'selected-candidates',recipientIds:[1,2],projectPart:null,
    content:{requiresBilingualOpening:false,libraryFingerprint:null,
      scenarios:[{title:'Synthetic audio',durationLimitSec:60,scriptPrompt:null}],
      audios:[{mime:'audio/wav',sizeBytes:bytes.length,sha256:digest}]}};
  const identity=prepareGroupCreationIdentity('ci-admin',key,intent);
  const input={identity,intent,claimToken:token,storageOrigin:origin};
  const fence={...intent.content.audios[0],path:groupAudioBatchPath(identity,token)+'/0.wav',order:0,payloadHash:identity.payloadHash};
  const query=vi.fn(async (strings:TemplateStringsArray)=>strings.join('').includes('roleplay_group_audio_write_claims')?[fence]:[{ok:1}]);
  const db={$queryRaw:query} as unknown as Pick<Prisma.TransactionClient,'$queryRaw'>;
  const read=vi.fn(async (_path:string,_signal:AbortSignal)=>new Response(new Uint8Array(bytes)).body!);
  const path=groupAudioBatchPath(identity,token)+'/0.wav';
  return {input,db,query,read,path,bytes,fence};
}
describe('experimental claim-bound group audio verification',()=>{
  it('derives stable separate namespaces without exposing raw token',()=>{
    const f=fixture();
    const path=groupAudioBatchPath(f.input.identity,token);
    expect(path).toMatch(/^base\/bulk-[a-f0-9-]{36}$/);
    expect(path).not.toContain(token);
    expect(groupAudioBatchPath(f.input.identity,token)).toBe(path);
    expect(groupAudioBatchPath(f.input.identity,'123e4567-e89b-42d3-a456-426614174002')).not.toBe(path);
    expect(groupAudioBatchPath({...f.input.identity,actorUserId:'other-admin'},token)).not.toBe(path);
    expect(groupAudioBatchPath({...f.input.identity,payloadHash:'f'.repeat(64)},token)).not.toBe(path);
  });
  it('reads and decodes actual WAV bytes after checking the exact winning claim',async()=>{
    const f=fixture();
    const result=await prepareVerifiedGroupPublication(f.db,{read:f.read},f.input);
    expect(result.verifiedAudio).toEqual([{...f.input.intent.content.audios[0],path:f.path,
      url:origin+'/storage/v1/object/public/roleplay-audio/'+f.path}]);
    expect(f.query).toHaveBeenCalledTimes(2);
    expect(f.query.mock.invocationCallOrder[1]).toBeLessThan(f.read.mock.invocationCallOrder[0]);
    expect(f.read).toHaveBeenCalledExactlyOnceWith(f.path,expect.any(AbortSignal));
  },60_000);
  it('never reads audio for a missing, ambiguous or unavailable claim',async()=>{
    for(const rows of [[],[{ok:1},{ok:1}],[{ok:0}]]){
      const f=fixture();f.query.mockResolvedValue(rows);
      await expect(verifyGroupAudioBatch(f.db,{read:f.read},f.input)).rejects.toMatchObject({code:'CLAIM_UNAVAILABLE'});
      expect(f.read).not.toHaveBeenCalled();
    }
    const f=fixture();f.query.mockRejectedValue(new Error('private database error'));
    await expect(verifyGroupAudioBatch(f.db,{read:f.read},f.input)).rejects.toMatchObject({code:'CLAIM_UNAVAILABLE'});
    expect(f.read).not.toHaveBeenCalled();
  });
  it('rejects missing, extra or mismatched write fences before reading any object',async()=>{
    const f=fixture();
    for(const rows of [[],[f.fence,f.fence],[{...f.fence,order:1}],[{...f.fence,path:'other'}],
      [{...f.fence,mime:'audio/mpeg'}],[{...f.fence,sizeBytes:1}],[{...f.fence,sha256:'b'.repeat(64)}],
      [{...f.fence,payloadHash:'c'.repeat(64)}]]){
      f.query.mockResolvedValueOnce([{ok:1}]).mockResolvedValueOnce(rows);
      await expect(verifyGroupAudioBatch(f.db,{read:f.read},f.input)).rejects.toMatchObject({code:'CLAIM_UNAVAILABLE'});
    }
    expect(f.read).not.toHaveBeenCalled();
  });
  it('rejects modified identity, insecure origin or unsupported mode before reads',async()=>{
    const f=fixture();
    for(const input of [
      {...f.input,identity:{...f.input.identity,recipientIds:[1]}},
      {...f.input,storageOrigin:'http://fixture.invalid'},
      {...f.input,storageOrigin:'https://fixture.invalid/private'},
      {...f.input,intent:{...f.input.intent,content:{...f.input.intent.content,requiresBilingualOpening:true}}},
    ]) await expect(verifyGroupAudioBatch(f.db,{read:f.read},input)).rejects.toMatchObject({code:'INVALID_REQUEST'});
    expect(f.query).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
  });
  it('rejects corrupted bytes even when their length matches',async()=>{
    const f=fixture();const wrong=Buffer.from(f.bytes);wrong[44]=1;
    f.read.mockResolvedValueOnce(new Response(new Uint8Array(wrong)).body!);
    await expect(verifyGroupAudioBatch(f.db,{read:f.read},f.input)).rejects.toMatchObject({code:'AUDIO_UNVERIFIED'});
  },60_000);
  it('rejects matching digest of bytes that are not decodable audio',async()=>{
    const f=fixture(Buffer.from('not a WAV'));
    await expect(verifyGroupAudioBatch(f.db,{read:f.read},f.input)).rejects.toMatchObject({code:'AUDIO_UNVERIFIED'});
  },60_000);
  it('does not retry unavailable objects or read after cancellation',async()=>{
    const f=fixture();f.read.mockRejectedValueOnce(new Error('private Storage error'));
    await expect(verifyGroupAudioBatch(f.db,{read:f.read},f.input)).rejects.toMatchObject({code:'AUDIO_UNVERIFIED'});
    expect(f.read).toHaveBeenCalledOnce();
    const g=fixture();const abort=new AbortController();abort.abort();
    await expect(verifyGroupAudioBatch(g.db,{read:g.read},g.input,abort.signal)).rejects.toMatchObject({code:'AUDIO_UNVERIFIED'});
    expect(g.query).not.toHaveBeenCalled();expect(g.read).not.toHaveBeenCalled();
  });
});
