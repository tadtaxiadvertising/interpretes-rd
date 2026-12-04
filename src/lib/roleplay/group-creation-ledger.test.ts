import { describe,expect,it,vi } from 'vitest';
vi.mock('server-only',()=>({}));
import { claimGroupCreation,completeGroupCreationInTransaction,lookupGroupCreationReceipt } from './group-creation-ledger';
import { buildGroupReceipt,prepareGroupCreationIdentity,type GroupRecipientOutcome,type GroupSessionEvidence } from './group-creation-contract';
import type { Prisma } from '@prisma/client';

const key='123e4567-e89b-42d3-a456-426614174000';
const token='123e4567-e89b-42d3-a456-426614174001';
const identity=prepareGroupCreationIdentity('admin-1',key,{
  recipientType:'selected-candidates',recipientIds:[2,1],projectPart:null,
  content:{requiresBilingualOpening:false,libraryFingerprint:null,scenarios:[{title:'Synthetic',durationLimitSec:60,scriptPrompt:null}],audios:[{mime:'audio/mpeg',sizeBytes:10,sha256:'a'.repeat(64)}]},
});
const outcomes:GroupRecipientOutcome[]=[{recipientId:1,status:'created',sessionId:'s1'},{recipientId:2,status:'blocked'}];
const sessions:GroupSessionEvidence[]=[{sessionId:'s1',candidateId:1,interpreterId:null,projectPart:null,scenarioCount:1}];
const receipt=buildGroupReceipt(identity,outcomes,sessions);
const row={actorUserId:identity.actorUserId,requestKey:key,payloadHash:identity.payloadHash,status:'COMPLETED',identity,receipt,completedAt:new Date()};
function fixture(){
  const query=vi.fn();const execute=vi.fn();
  const db={$queryRaw:query,$executeRaw:execute} as unknown as Pick<Prisma.TransactionClient,'$queryRaw'|'$executeRaw'>;
  return {db,query,execute};
}

describe('experimental group creation ledger',()=>{
  it('only returns a server-private token when a new claim was inserted',async()=>{
    const {db,query}=fixture();
    query.mockImplementationOnce((_strings,...values)=>Promise.resolve([{claimToken:values.at(-1)}]));
    const result=await claimGroupCreation(db,identity);
    expect(result.kind).toBe('CLAIMED');
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0][0].join('')).toContain('ON CONFLICT (actor_user_id,request_key) DO NOTHING');
  });
  it('never returns a claim token for a duplicate, conflicting or missing claim',async()=>{
    for(const [existing,kind] of [
      [row,'VERIFY_RECEIPT'],[{...row,status:'IN_PROGRESS',receipt:null,completedAt:null},'IN_PROGRESS'],
      [{...row,payloadHash:'f'.repeat(64)},'CONFLICT'],[null,'REVIEW_REQUIRED'],
      [{...row,identity:{...identity,recipientIds:[3]}},'REVIEW_REQUIRED'],
    ] as const){
      const {db,query}=fixture();
      query.mockResolvedValueOnce([]).mockResolvedValueOnce(existing?[existing]:[]);
      expect(await claimGroupCreation(db,identity)).toEqual({kind});
    }
  });
  it('does not retry when the store fails',async()=>{
    const {db,query}=fixture();
    query.mockRejectedValueOnce(new Error('private error'));
    await expect(claimGroupCreation(db,identity)).rejects.toMatchObject({code:'STORE_UNAVAILABLE',message:'STORE_UNAVAILABLE'});
    expect(query).toHaveBeenCalledOnce();
  });
  it('validates before CAS and rejects a lost or already finalized claim',async()=>{
    const {db,execute}=fixture();
    await expect(completeGroupCreationInTransaction(db,identity,token,outcomes,[])).rejects.toMatchObject({code:'COMPLETION_REJECTED'});
    expect(execute).not.toHaveBeenCalled();
    execute.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(completeGroupCreationInTransaction(db,identity,token,outcomes,sessions)).rejects.toMatchObject({code:'COMPLETION_REJECTED'});
    expect(await completeGroupCreationInTransaction(db,identity,token,outcomes,sessions)).toEqual(receipt);
    expect(execute.mock.calls[0][0].join('')).toContain("AND status='IN_PROGRESS'");
    expect(execute.mock.calls[0]).toContain(token);
  });
  it('loads only exact session IDs and reconstructs a verified receipt',async()=>{
    const {db,query}=fixture();
    query.mockResolvedValueOnce([row]);
    const load=vi.fn().mockResolvedValue(sessions);
    expect(await lookupGroupCreationReceipt(db,'admin-1',key,load)).toEqual(receipt);
    expect(load).toHaveBeenCalledExactlyOnceWith(['s1']);
    expect(query.mock.calls[0]).toContain('admin-1');
    expect(query.mock.calls[0]).toContain(key);
  });
  it('fails closed for corrupted receipt, missing session, wrong ownership or foreign claim',async()=>{
    for(const change of [
      {actorUserId:'admin-2'},
      {receipt:{...receipt,recipients:[{recipientId:99,status:'created',sessionId:'foreign'},outcomes[1]]}},
      {receipt:{...receipt,createdCount:2}},
      {completedAt:null},
    ]){
      const {db,query}=fixture();
      query.mockResolvedValueOnce([{...row,...change}]);
      expect(await lookupGroupCreationReceipt(db,'admin-1',key,vi.fn().mockResolvedValue(sessions))).toEqual({status:'REVIEW_REQUIRED'});
    }
    for(const evidence of [[],[{...sessions[0],candidateId:2}]]){
      const {db,query}=fixture();
      query.mockResolvedValueOnce([row]);
      expect(await lookupGroupCreationReceipt(db,'admin-1',key,vi.fn().mockResolvedValue(evidence))).toEqual({status:'REVIEW_REQUIRED'});
    }
  });
  it('keeps zero creations, pending and missing distinct without session queries',async()=>{
    const none=buildGroupReceipt(identity,[{recipientId:1,status:'blocked'},{recipientId:2,status:'unavailable'}],[]);
    const {db,query}=fixture();
    query.mockResolvedValueOnce([{...row,status:'NO_CREATIONS',receipt:none}]).mockResolvedValueOnce([{...row,status:'IN_PROGRESS',receipt:null,completedAt:null}]).mockResolvedValueOnce([]);
    const load=vi.fn().mockResolvedValue([]);
    expect(await lookupGroupCreationReceipt(db,'admin-1',key,load)).toEqual(none);
    expect(await lookupGroupCreationReceipt(db,'admin-1',key,load)).toEqual({status:'IN_PROGRESS'});
    expect(await lookupGroupCreationReceipt(db,'admin-1',key,load)).toEqual({status:'NOT_FOUND'});
    expect(load).toHaveBeenCalledExactlyOnceWith([]);
  });
});
