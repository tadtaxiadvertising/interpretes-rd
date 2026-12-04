import { createHash } from 'node:crypto';
import { isCustomRoleplayRecipientType, parseCustomRoleplayRecipientIds, type CustomRoleplayRecipientType } from './custom-recipient-selection';
import { fingerprintRoleplayCreation, type RoleplayCreationFingerprintInput } from './creation-idempotency-ledger';
import { parseRoleplayReceiptRequest } from './creation-receipt';
import { ROLEPLAY_MAX_SCENARIOS } from '@/lib/roleplay-limits';

const SHA256=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SESSION_ID=/^[a-zA-Z0-9_-]{1,128}$/;
type ProjectPart={versionId:string;partNumber:number;partDigest:string};
type Content=Omit<RoleplayCreationFingerprintInput,'participantType'|'participantId'>;
export type GroupCreationIntent={
  recipientType:CustomRoleplayRecipientType;
  recipientIds:readonly number[];
  projectPart:ProjectPart|null;
  content:Content;
};
export type GroupCreationIdentity={
  actorUserId:string;requestKey:string;payloadHash:string;
  recipientType:CustomRoleplayRecipientType;recipientIds:readonly number[];
  projectPart:ProjectPart|null;scenarioCount:number;
};
export class InvalidGroupCreationContract extends Error {
  constructor(){super('INVALID_GROUP_CREATION_CONTRACT');this.name='InvalidGroupCreationContract';}
}
const invalid=():never=>{throw new InvalidGroupCreationContract();};

function normalizedIds(ids:readonly number[]):number[]{
  if(!Array.isArray(ids)||ids.some(id=>typeof id!=='number')) return invalid();
  return parseCustomRoleplayRecipientIds(ids.map(String))??invalid();
}
function validPart(part:ProjectPart|null):boolean {
  return part===null||Boolean(part&&typeof part.versionId==='string'&&UUID.test(part.versionId)&&
    Number.isSafeInteger(part.partNumber)&&part.partNumber>=1&&part.partNumber<=500&&
    typeof part.partDigest==='string'&&SHA256.test(part.partDigest));
}
function canonicalPart(part:ProjectPart|null):ProjectPart|null{
  return part===null?null:{versionId:part.versionId,partNumber:part.partNumber,partDigest:part.partDigest};
}

/** Isolated contract, not a route. Caller must authenticate actor and obtain
 * full audio digests and immutable project identity from trusted server reads.
 * Eligibility results are deliberately excluded from the request identity. */
export function prepareGroupCreationIdentity(actorUserId:string,requestKey:string,intent:GroupCreationIntent):GroupCreationIdentity{
  if(typeof actorUserId!=='string'||!actorUserId.trim()||actorUserId.length>256||
    !intent||!isCustomRoleplayRecipientType(intent.recipientType)||!validPart(intent.projectPart)) return invalid();
  try{parseRoleplayReceiptRequest({requestKey});}catch{return invalid();}
  const recipientIds=normalizedIds(intent.recipientIds);
  const projectPart=canonicalPart(intent.projectPart);
  // Reuse the existing canonical content validator with a fixed neutral
  // legacy scope. The outer domain and explicit recipient type/IDs are what
  // identify a group; this subhash never authorizes a legacy bulk request.
  let contentHash:string;
  try{contentHash=fingerprintRoleplayCreation({...intent.content,participantType:'all-active-interpreters',participantId:null});}
  catch{return invalid();}
  const payloadHash=createHash('sha256').update(JSON.stringify({
    domain:'roleplay-group-creation-v1',recipientType:intent.recipientType,recipientIds,projectPart,contentHash,
  })).digest('hex');
  return {actorUserId,requestKey,payloadHash,recipientType:intent.recipientType,recipientIds,projectPart,scenarioCount:intent.content.scenarios.length};
}

export type GroupRecipientOutcome=
  | {recipientId:number;status:'created';sessionId:string}
  | {recipientId:number;status:'blocked'|'unavailable'};
export type GroupSessionEvidence={
  sessionId:string;candidateId:number|null;interpreterId:number|null;projectPart:ProjectPart|null;scenarioCount:number;
};
export type GroupReceipt={
  status:'COMPLETED'|'NO_CREATIONS';
  requestedCount:number;createdCount:number;skippedCount:number;unavailableCount:number;scenarioCount:number;
  recipients:GroupRecipientOutcome[];
};

/** Validate one result per requested recipient and exactly the created sessions.
 * Caller must load trusted session ownership and project bindings, not echo
 * request data. No invitation credentials are ever copied into the receipt.
 * This helper is shared by a future transactional writer and receipt reader. */
export function normalizeGroupCreationIdentity(identity:GroupCreationIdentity):GroupCreationIdentity{
  if(!identity) return invalid();
  const ids=normalizedIds(identity.recipientIds);
  if(typeof identity.actorUserId!=='string'||!identity.actorUserId.trim()||identity.actorUserId.length>256||
      typeof identity.payloadHash!=='string'||!SHA256.test(identity.payloadHash)) return invalid();
  try{parseRoleplayReceiptRequest({requestKey:identity.requestKey});}catch{return invalid();}
  if(!isCustomRoleplayRecipientType(identity.recipientType)||!validPart(identity.projectPart)||
      !Number.isSafeInteger(identity.scenarioCount)||identity.scenarioCount<1||identity.scenarioCount>ROLEPLAY_MAX_SCENARIOS) return invalid();
  return {actorUserId:identity.actorUserId,requestKey:identity.requestKey,payloadHash:identity.payloadHash,recipientType:identity.recipientType,recipientIds:ids,projectPart:canonicalPart(identity.projectPart),scenarioCount:identity.scenarioCount};
}

export function buildGroupReceipt(
  identity:GroupCreationIdentity,outcomes:readonly GroupRecipientOutcome[],sessions:readonly GroupSessionEvidence[],
):GroupReceipt{
  identity=normalizeGroupCreationIdentity(identity);
  const ids=identity.recipientIds;
  if(!Array.isArray(outcomes)||outcomes.length!==ids.length||!Array.isArray(sessions)||sessions.length>ids.length) return invalid();
  const byRecipient=new Map<number,GroupRecipientOutcome>();
  const bySession=new Map<string,GroupSessionEvidence>();
  for(const session of sessions){
    if(!session||typeof session.sessionId!=='string'||!SESSION_ID.test(session.sessionId)||bySession.has(session.sessionId)||
      !validPart(session.projectPart)||session.scenarioCount!==identity.scenarioCount) return invalid();
    bySession.set(session.sessionId,session);
  }
  const used=new Set<string>();
  for(const result of outcomes){
    if(!result||!ids.includes(result.recipientId)||byRecipient.has(result.recipientId)) return invalid();
    if(result.status==='created'){
      if(typeof result.sessionId!=='string'||!SESSION_ID.test(result.sessionId)||used.has(result.sessionId)) return invalid();
      const session=bySession.get(result.sessionId);
      if(!session||JSON.stringify(canonicalPart(session.projectPart))!==JSON.stringify(canonicalPart(identity.projectPart))) return invalid();
      const owns=identity.recipientType==='selected-candidates'
        ? session.candidateId===result.recipientId
        : session.candidateId===null&&session.interpreterId===result.recipientId;
      if(!owns) return invalid();
      used.add(result.sessionId);
      byRecipient.set(result.recipientId,{recipientId:result.recipientId,status:'created',sessionId:result.sessionId});
    }else if(result.status==='blocked'||result.status==='unavailable'){
      if('sessionId' in result) return invalid();
      byRecipient.set(result.recipientId,{recipientId:result.recipientId,status:result.status});
    }else return invalid();
  }
  if(used.size!==sessions.length) return invalid();
  const recipients=ids.map(id=>byRecipient.get(id)??invalid());
  const createdCount=used.size;
  const skippedCount=recipients.filter(row=>row.status==='blocked').length;
  return {status:createdCount?'COMPLETED':'NO_CREATIONS',requestedCount:ids.length,createdCount,skippedCount,
    unavailableCount:ids.length-createdCount-skippedCount,scenarioCount:identity.scenarioCount,recipients};
}

/** A lookup alone never authorizes another upload. A missing or corrupt
 * claim after an ambiguous response requires reconciliation, not replay. */
export function decideExistingGroupClaim(
  requested:GroupCreationIdentity,existing:{actorUserId:string;requestKey:string;payloadHash:string;status:string}|null,
):'REVIEW_REQUIRED'|'CONFLICT'|'IN_PROGRESS'|'VERIFY_RECEIPT'{
  if(!existing||existing.actorUserId!==requested.actorUserId||existing.requestKey!==requested.requestKey) return 'REVIEW_REQUIRED';
  if(existing.payloadHash!==requested.payloadHash) return 'CONFLICT';
  if(existing.status==='IN_PROGRESS') return 'IN_PROGRESS';
  if(existing.status==='COMPLETED'||existing.status==='NO_CREATIONS') return 'VERIFY_RECEIPT';
  return 'REVIEW_REQUIRED';
}
