import {describe,it,expect,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import type {Prisma,PrismaClient} from '@prisma/client';
import {publishVerifiedGroupTransaction} from './group-transaction-publisher';
import {groupAudioBatchPath} from './group-audio-batch-path';
import {prepareGroupCreationIdentity,type GroupCreationIntent} from './group-creation-contract';

const key='123e4567-e89b-42d3-a456-426614174000';
const token='123e4567-e89b-42d3-a456-426614174001';
const origin='https://fixture.invalid';
function input(candidate=true){
  const intent:GroupCreationIntent={recipientType:candidate?'selected-candidates':'selected-interpreters',recipientIds:[3,1,2],projectPart:null,
    content:{requiresBilingualOpening:false,libraryFingerprint:null,scenarios:[{title:'Fixture',durationLimitSec:60,scriptPrompt:null}],
      audios:[{mime:'audio/mpeg',sizeBytes:10,sha256:'a'.repeat(64)}]}};
  const identity=prepareGroupCreationIdentity('admin-1',key,intent);
  const path=groupAudioBatchPath(identity,token)+'/0.mp3';
  return {intent,identity,claimToken:token,storageOrigin:origin,
    verifiedAudio:[{...intent.content.audios[0],path,url:'private-'+path}]};
}
function fixture(candidate=true){
  const created:string[]=[];
  const query=vi.fn(async (strings:TemplateStringsArray,...values:unknown[])=>{
    const sql=strings.join('');
    if(sql.includes('pg_advisory_xact_lock')) return [{locked:1}];
    if(sql.includes('SELECT 1 AS ok')) return [{ok:1}];
    if(sql.includes('FROM public.roleplay_group_audio_write_claims')) return input(candidate).verifiedAudio.map((item,order)=>({...item,order,payloadHash:input(candidate).identity.payloadHash}));
    if(sql.includes('INSERT INTO public.roleplay_sessions')){
      created.push(String(values[0]));return [{id:values[0]}];
    }
    if(sql.includes('FROM public.roleplay_sessions s')) return created.map(sessionId=>({
      sessionId,originActor:'admin-1',originKey:key,candidateId:candidate?1:null,interpreterId:candidate?null:1,
      bindingSessionId:null,bindingCandidateId:null,bindingInterpreterId:null,versionId:null,partNumber:null,
      partDigest:null,sealed:null,verifiedPartDigest:null,scenarioCount:1,distinctOrders:1,firstOrder:0,lastOrder:0,
    }));
    throw new Error('Unexpected query');
  });
  const eligible=vi.fn(async (args:{where:{id:number}})=>args.where.id===3?null:{id:args.where.id});
  const occupied=vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({id:'existing'});
  const scenarios=vi.fn().mockResolvedValue({count:1});
  const access=vi.fn().mockResolvedValue({});
  const execute=vi.fn().mockResolvedValue(1);
  const tx={$queryRaw:query,$executeRaw:execute,recruitmentCandidate:{findFirst:eligible},interpreter:{findFirst:eligible},
    roleplaySession:{findFirst:occupied},roleplayScenario:{createMany:scenarios},roleplayAccess:{create:access}} as unknown as Prisma.TransactionClient;
  const transaction=vi.fn(async(callback:(client:Prisma.TransactionClient)=>Promise<unknown>)=>callback(tx));
  const db={$transaction:transaction} as unknown as Pick<PrismaClient,'$transaction'>;
  return {db,query,execute,eligible,occupied,scenarios,access,transaction,created};
}

describe('experimental verified group transaction publisher',()=>{
  it.each([true,false])('creates only eligible recipients and persists receipt in the same transaction (candidate=%s)',async candidate=>{
    const f=fixture(candidate);
    const result=await publishVerifiedGroupTransaction(f.db,input(candidate));
    expect(result).toMatchObject({status:'COMPLETED',requestedCount:3,createdCount:1,skippedCount:1,unavailableCount:1,
      recipients:[{recipientId:1,status:'created',sessionId:f.created[0]},{recipientId:2,status:'blocked'},{recipientId:3,status:'unavailable'}]});
    expect(f.query.mock.calls.slice(0,3).map(call=>call[1])).toEqual([1,2,3].map(id=>'roleplay:'+(candidate?'candidate':'interpreter')+':'+id));
    expect(f.transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function),{isolationLevel:'ReadCommitted',timeout:60_000});
    expect(f.scenarios).toHaveBeenCalledExactlyOnceWith({data:[expect.objectContaining({sessionId:f.created[0],order:0,title:'Fixture',baseAudioUrl:input(candidate).verifiedAudio[0].url})]});
    expect(f.access).toHaveBeenCalledTimes(candidate?1:0);
    if(candidate) expect(f.access.mock.calls[0][0].data.inviteCode).toMatch(/^[A-F0-9]{24}$/);
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.execute.mock.invocationCallOrder[0]).toBeGreaterThan(f.query.mock.invocationCallOrder.at(-1)!);
    expect(JSON.stringify(result)).not.toContain('inviteCode');
  });
  it('rejects unsupported modes, modified payload or foreign audio before transaction',async()=>{
    const f=fixture();
    const base=input();
    for(const bad of [
      {...base,claimToken:'bad'},
      {...base,claimToken:'123e4567-e89b-42d3-a456-426614174002'},
      {...base,intent:{...base.intent,recipientIds:[1,2]}},
      {...base,intent:{...base.intent,content:{...base.intent.content,requiresBilingualOpening:true}}},
      {...base,verifiedAudio:[{...base.verifiedAudio[0],url:'https://other.invalid/audio.mp3'}]},
      {...base,verifiedAudio:[{...base.verifiedAudio[0],url:origin+'/storage/v1/object/public/roleplay-audio/'+base.verifiedAudio[0].path}]},
      {...base,verifiedAudio:[{...base.verifiedAudio[0],sha256:'b'.repeat(64)}]},
      {...base,verifiedAudio:[{...base.verifiedAudio[0],path:'base/foreign/0.mp3'}]},
    ]) await expect(publishVerifiedGroupTransaction(f.db,bad)).rejects.toMatchObject({code:'INVALID_REQUEST'});
    expect(f.transaction).not.toHaveBeenCalled();
  });
  it('rejects an absent or finalized claim before creating anything',async()=>{
    const f=fixture();
    f.query.mockResolvedValueOnce([{locked:1}]).mockResolvedValueOnce([{locked:1}]).mockResolvedValueOnce([{locked:1}]).mockResolvedValueOnce([]);
    await expect(publishVerifiedGroupTransaction(f.db,input())).rejects.toMatchObject({code:'COMPLETION_REJECTED'});
    expect(f.eligible).not.toHaveBeenCalled();
    expect(f.scenarios).not.toHaveBeenCalled();
    expect(f.execute).not.toHaveBeenCalled();
  });
  it('rejects a pending claim with missing or mismatched audio fences before any session writes',async()=>{
    for(const rows of [[],[{...input().verifiedAudio[0],order:0,payloadHash:'b'.repeat(64)}]]){
      const f=fixture();
      f.query.mockResolvedValueOnce([{locked:1}]).mockResolvedValueOnce([{locked:1}]).mockResolvedValueOnce([{locked:1}]).mockResolvedValueOnce([{ok:1}]).mockResolvedValueOnce(rows);
      await expect(publishVerifiedGroupTransaction(f.db,input())).rejects.toMatchObject({code:'COMPLETION_REJECTED'});
      expect(f.eligible).not.toHaveBeenCalled();
      expect(f.created).toEqual([]);
      expect(f.execute).not.toHaveBeenCalled();
    }
  });
  it('propagates an incomplete write and does not finalize a partial receipt',async()=>{
    const f=fixture();
    f.scenarios.mockResolvedValueOnce({count:0});
    await expect(publishVerifiedGroupTransaction(f.db,input())).rejects.toMatchObject({code:'COMPLETION_REJECTED'});
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.access).not.toHaveBeenCalled();
  });
  it('propagates a failed final CAS to abort the outer transaction',async()=>{
    const f=fixture();
    f.execute.mockResolvedValueOnce(0);
    await expect(publishVerifiedGroupTransaction(f.db,input())).rejects.toMatchObject({code:'COMPLETION_REJECTED'});
    expect(f.transaction).toHaveBeenCalledOnce();
  });
  it('records explicit zero creations without creating sessions or invitations',async()=>{
    const f=fixture();
    f.eligible.mockResolvedValue(null);
    expect(await publishVerifiedGroupTransaction(f.db,input())).toMatchObject({status:'NO_CREATIONS',createdCount:0,unavailableCount:3});
    expect(f.created).toEqual([]);
    expect(f.scenarios).not.toHaveBeenCalled();
    expect(f.access).not.toHaveBeenCalled();
    expect(f.execute).toHaveBeenCalledOnce();
  });
});
