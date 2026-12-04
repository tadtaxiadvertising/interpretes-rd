import { describe,expect,it,vi } from 'vitest';
vi.mock('server-only',()=>({}));
import { loadGroupSessionEvidence,recoverGroupReceiptSnapshot } from './group-creation-evidence';
import { prepareGroupCreationIdentity,buildGroupReceipt } from './group-creation-contract';
import type { Prisma,PrismaClient } from '@prisma/client';

const key='123e4567-e89b-42d3-a456-426614174000';
const part={versionId:'00000000-0000-0000-0000-000000000011',partNumber:1,partDigest:'a'.repeat(64)};
const unbound={originActor:'admin-1',originKey:key,sessionId:'s1',candidateId:1,interpreterId:9,bindingSessionId:null,bindingCandidateId:null,bindingInterpreterId:null,
  versionId:null,partNumber:null,partDigest:null,sealed:null,verifiedPartDigest:null,scenarioCount:1,distinctOrders:1,firstOrder:0,lastOrder:0};
const bound={...unbound,bindingSessionId:'s1',bindingCandidateId:1,versionId:part.versionId,partNumber:1,partDigest:part.partDigest,sealed:true,verifiedPartDigest:part.partDigest};
const identity=prepareGroupCreationIdentity('admin-1',key,{recipientType:'selected-candidates',recipientIds:[1],projectPart:part,
  content:{requiresBilingualOpening:false,libraryFingerprint:null,scenarios:[{title:'Synthetic',durationLimitSec:60,scriptPrompt:null}],audios:[{mime:'audio/mpeg',sizeBytes:10,sha256:'b'.repeat(64)}]}});
const evidence={sessionId:'s1',candidateId:1,interpreterId:9,projectPart:part,scenarioCount:1};
const receipt=buildGroupReceipt(identity,[{recipientId:1,status:'created',sessionId:'s1'}],[evidence]);
const claim={actorUserId:'admin-1',requestKey:key,payloadHash:identity.payloadHash,status:'COMPLETED',identity,receipt,completedAt:new Date()};
function fixture(){
  const query=vi.fn();
  const execute=vi.fn().mockResolvedValue(0);
  const tx={$queryRaw:query,$executeRaw:execute} as unknown as Prisma.TransactionClient;
  const transaction=vi.fn(async (callback:(client:Prisma.TransactionClient)=>Promise<unknown>)=>callback(tx));
  const db={$transaction:transaction} as unknown as Pick<PrismaClient,'$transaction'>;
  return {query,execute,tx,transaction,db};
}

describe('experimental group receipt evidence snapshot',()=>{
  it('queries only validated session IDs and returns minimal verified evidence',async()=>{
    const {tx,query}=fixture();
    query.mockResolvedValueOnce([bound]);
    expect(await loadGroupSessionEvidence(tx,'admin-1',key,['s1'])).toEqual([evidence]);
    expect(query.mock.calls[0].slice(1)).toEqual(['admin-1',key,51]);
    expect(query.mock.calls[0][0].join('')).toContain('count(DISTINCT r."order")');
    expect(query.mock.calls[0][0].join('')).not.toMatch(/base_audio|token_hash|invite_code|email/i);
  });
  it('handles a genuine non-project session without assuming missing registry is safe',async()=>{
    const {tx,query}=fixture();
    query.mockResolvedValueOnce([unbound]);
    expect(await loadGroupSessionEvidence(tx,'admin-1',key,['s1'])).toEqual([{...evidence,projectPart:null}]);
    query.mockRejectedValueOnce(new Error('registry missing'));
    await expect(loadGroupSessionEvidence(tx,'admin-1',key,['s1'])).rejects.toThrow();
  });
  it('rejects malformed or duplicate IDs before reading, including oversized sets',async()=>{
    const {tx,query}=fixture();
    for(const ids of [['s1','s1'],['bad/id'],[''],Array.from({length:51},(_,i)=>'s'+i)]){
      await expect(loadGroupSessionEvidence(tx,'admin-1',key,ids)).rejects.toMatchObject({code:'INVALID_REQUEST'});
    }
    expect(query).not.toHaveBeenCalled();
    query.mockResolvedValueOnce([]);
    expect(await loadGroupSessionEvidence(tx,'admin-1',key,[])).toEqual([]);
    expect(query).toHaveBeenCalledOnce();
  });
  it('fails closed for missing, duplicate, foreign, or inconsistent evidence',async()=>{
    for(const rows of [
      [{...bound,bindingCandidateId:2}],[{...bound,bindingInterpreterId:9}],
      [{...bound,sealed:false}],[{...bound,verifiedPartDigest:'c'.repeat(64)}],
      [{...bound,scenarioCount:2,distinctOrders:1,lastOrder:1}],
      [{...bound,firstOrder:1,lastOrder:1}],[{...bound,candidateId:null,interpreterId:null}],
      [{...unbound,versionId:part.versionId}]]){
      const {tx,query}=fixture();
      query.mockResolvedValueOnce(rows);
      expect(await loadGroupSessionEvidence(tx,'admin-1',key,['s1'])).toEqual([]);
    }
  });
  it('rejects missing, extra, foreign and legacy origins, even for zero creations',async()=>{
    for(const rows of [[],[bound,bound],[{...bound,sessionId:'other'}],[{...bound,originActor:'other-admin'}],[{...bound,originKey:'other-key'}],[{...bound,originActor:null,originKey:null}],[bound,{...bound,sessionId:'extra'}]]){
      const {tx,query}=fixture();
      query.mockResolvedValueOnce(rows);
      await expect(loadGroupSessionEvidence(tx,'admin-1',key,['s1'])).rejects.toMatchObject({code:'COMPLETION_REJECTED'});
    }
    const {tx,query}=fixture();
    query.mockResolvedValueOnce([bound]);
    await expect(loadGroupSessionEvidence(tx,'admin-1',key,[])).rejects.toMatchObject({code:'COMPLETION_REJECTED'});
  });
  it('allows only a matching interpreter binding with no candidate owner',async()=>{
    const {tx,query}=fixture();
    query.mockResolvedValueOnce([{...bound,candidateId:null,bindingCandidateId:null,bindingInterpreterId:9}]);
    expect(await loadGroupSessionEvidence(tx,'admin-1',key,['s1'])).toEqual([{...evidence,candidateId:null}]);
  });
  it('reads claim and evidence in a single read-only repeatable-read transaction',async()=>{
    const {db,tx,query,execute,transaction}=fixture();
    query.mockResolvedValueOnce([claim]).mockResolvedValueOnce([bound]);
    expect(await recoverGroupReceiptSnapshot(db,'admin-1',key)).toEqual(receipt);
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function),{isolationLevel:'RepeatableRead'});
    expect(execute.mock.calls[0][0].join('')).toBe('SET TRANSACTION READ ONLY');
    expect(execute.mock.invocationCallOrder[0]).toBeLessThan(query.mock.invocationCallOrder[0]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1].slice(1)).toEqual(['admin-1',key,51]);
    expect(tx.$queryRaw).toBe(query);
  });
  it('does not read sessions for unknown or pending claims',async()=>{
    const {db,query}=fixture();
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([{...claim,status:'IN_PROGRESS',receipt:null,completedAt:null}]);
    expect(await recoverGroupReceiptSnapshot(db,'admin-1',key)).toEqual({status:'NOT_FOUND'});
    expect(await recoverGroupReceiptSnapshot(db,'admin-1',key)).toEqual({status:'IN_PROGRESS'});
    expect(query).toHaveBeenCalledTimes(2);
  });
  it('returns review for missing evidence and never retries a failing database read',async()=>{
    const {db,query}=fixture();
    query.mockResolvedValueOnce([claim]).mockResolvedValueOnce([]);
    expect(await recoverGroupReceiptSnapshot(db,'admin-1',key)).toEqual({status:'REVIEW_REQUIRED'});
    query.mockResolvedValueOnce([claim]).mockRejectedValueOnce(new Error('private schema error'));
    await expect(recoverGroupReceiptSnapshot(db,'admin-1',key)).rejects.toMatchObject({code:'STORE_UNAVAILABLE',message:'STORE_UNAVAILABLE'});
    expect(query).toHaveBeenCalledTimes(4);
  });
});
