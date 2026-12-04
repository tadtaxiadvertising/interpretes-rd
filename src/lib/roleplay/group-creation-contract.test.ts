import { describe,expect,it } from 'vitest';
import { buildGroupReceipt,decideExistingGroupClaim,prepareGroupCreationIdentity,InvalidGroupCreationContract,type GroupCreationIntent,type GroupRecipientOutcome,type GroupSessionEvidence } from './group-creation-contract';

const key='123e4567-e89b-42d3-a456-426614174000';
const part={versionId:'00000000-0000-0000-0000-000000000011',partNumber:1,partDigest:'a'.repeat(64)};
const intent=():GroupCreationIntent=>({
  recipientType:'selected-candidates',recipientIds:[3,1,2],projectPart:part,
  content:{requiresBilingualOpening:false,libraryFingerprint:null,
    scenarios:[{title:'Synthetic scenario',durationLimitSec:60,scriptPrompt:null}],
    audios:[{mime:'audio/mpeg',sizeBytes:10,sha256:'b'.repeat(64)}]},
});
const identity=()=>prepareGroupCreationIdentity('admin-1',key,intent());
const outcomes:GroupRecipientOutcome[]=[{recipientId:3,status:'unavailable'},{recipientId:1,status:'created',sessionId:'s1'},{recipientId:2,status:'blocked'}];
const sessions:GroupSessionEvidence[]=[{sessionId:'s1',candidateId:1,interpreterId:99,projectPart:part,scenarioCount:1}];

describe('isolated group creation contract',()=>{
  it('canonicalizes exact selection and never changes the legacy identity contract',()=>{
    const first=identity();
    expect(first.recipientIds).toEqual([1,2,3]);
    expect(prepareGroupCreationIdentity('admin-1',key,{...intent(),recipientIds:[2,3,1]})).toEqual(first);
    for(const change of [
      {recipientIds:[1,2]}, {recipientType:'selected-interpreters' as const},
      {projectPart:null},{projectPart:{...part,partNumber:2}},{projectPart:{...part,partDigest:'c'.repeat(64)}},
      {content:{...intent().content,requiresBilingualOpening:true}},
      {content:{...intent().content,audios:[{...intent().content.audios[0],sha256:'d'.repeat(64)}]}},
      {content:{...intent().content,libraryFingerprint:'e'.repeat(64),audios:[]}},
    ]) expect(prepareGroupCreationIdentity('admin-1',key,{...intent(),...change}).payloadHash).not.toBe(first.payloadHash);
  });
  it('rejects malformed scopes, keys, project identity and content',()=>{
    for(const change of [
      {recipientIds:[]},{recipientIds:[1,1]},{recipientIds:[0]},{recipientIds:[1.5]},
      {recipientIds:Array.from({length:51},(_,i)=>i+1)},
      {projectPart:{...part,versionId:'browser-fingerprint'}},
      {projectPart:{...part,partNumber:0}},
      {content:{...intent().content,audios:[]}},
    ]) expect(()=>prepareGroupCreationIdentity('admin-1',key,{...intent(),...change})).toThrow(InvalidGroupCreationContract);
    expect(()=>prepareGroupCreationIdentity('',key,intent())).toThrow(InvalidGroupCreationContract);
    expect(()=>prepareGroupCreationIdentity('admin-1','invalid',intent())).toThrow(InvalidGroupCreationContract);
  });
  it('derives counts and sanitizes a receipt, preserving candidate ownership precedence',()=>{
    const result=buildGroupReceipt(identity(),[{...outcomes[0]}, {...outcomes[1],inviteToken:'must-not-leak'} as GroupRecipientOutcome,outcomes[2]],sessions);
    expect(result).toEqual({status:'COMPLETED',requestedCount:3,createdCount:1,skippedCount:1,unavailableCount:1,scenarioCount:1,
      recipients:[{recipientId:1,status:'created',sessionId:'s1'},{recipientId:2,status:'blocked'},{recipientId:3,status:'unavailable'}]});
  });
  it('does not label a group without sessions as a successful creation',()=>{
    expect(buildGroupReceipt(identity(),[{recipientId:1,status:'blocked'},{recipientId:2,status:'blocked'},{recipientId:3,status:'unavailable'}],[])).toMatchObject({status:'NO_CREATIONS',createdCount:0,skippedCount:2,unavailableCount:1});
  });
  it('rejects missing, duplicate or foreign recipients and session evidence',()=>{
    for(const rows of [
      outcomes.slice(1),[outcomes[0],outcomes[1],outcomes[1]],
      [outcomes[0],outcomes[1],{recipientId:4,status:'blocked'} as const],
      [outcomes[0],outcomes[1],{recipientId:2,status:'created',sessionId:'s1'} as const],
      [outcomes[0],outcomes[1],{recipientId:2,status:'blocked',sessionId:'other'} as GroupRecipientOutcome],
    ]) expect(()=>buildGroupReceipt(identity(),rows,sessions)).toThrow(InvalidGroupCreationContract);
    for(const evidence of [
      [],[...sessions,...sessions],[{...sessions[0],candidateId:2}],
      [{...sessions[0],scenarioCount:2}],[{...sessions[0],projectPart:null}],[{...sessions[0],projectPart:{...part,partNumber:2}}],
      [...sessions,{...sessions[0],sessionId:'extra'}],
    ]) expect(()=>buildGroupReceipt(identity(),outcomes,evidence)).toThrow(InvalidGroupCreationContract);
  });
  it('does not replay a candidate-owned session as an interpreter assignment',()=>{
    const interpreter=prepareGroupCreationIdentity('admin-1',key,{...intent(),recipientType:'selected-interpreters'});
    expect(()=>buildGroupReceipt(interpreter,outcomes,[{...sessions[0],interpreterId:1}])).toThrow(InvalidGroupCreationContract);
    expect(buildGroupReceipt(interpreter,outcomes,[{...sessions[0],candidateId:null,interpreterId:1}]).createdCount).toBe(1);
  });
  it('keeps missing, foreign, mismatched and pending claims from authorizing new upload',()=>{
    const request=identity();
    const existing={actorUserId:request.actorUserId,requestKey:key,payloadHash:request.payloadHash,status:'IN_PROGRESS'};
    expect(decideExistingGroupClaim(request,null)).toBe('REVIEW_REQUIRED');
    expect(decideExistingGroupClaim(request,{...existing,actorUserId:'admin-2'})).toBe('REVIEW_REQUIRED');
    expect(decideExistingGroupClaim(request,{...existing,payloadHash:'0'.repeat(64)})).toBe('CONFLICT');
    expect(decideExistingGroupClaim(request,existing)).toBe('IN_PROGRESS');
    expect(decideExistingGroupClaim(request,{...existing,status:'COMPLETED'})).toBe('VERIFY_RECEIPT');
    expect(decideExistingGroupClaim(request,{...existing,status:'NO_CREATIONS'})).toBe('VERIFY_RECEIPT');
    expect(decideExistingGroupClaim(request,{...existing,status:'unexpected'})).toBe('REVIEW_REQUIRED');
  });
});
