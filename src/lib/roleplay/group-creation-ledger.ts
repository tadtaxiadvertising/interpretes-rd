import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { parseRoleplayReceiptRequest } from './creation-receipt';
import { buildGroupReceipt, normalizeGroupCreationIdentity, decideExistingGroupClaim, type GroupCreationIdentity, type GroupReceipt, type GroupRecipientOutcome, type GroupSessionEvidence } from './group-creation-contract';

type Reader=Pick<Prisma.TransactionClient,'$queryRaw'>;
type Writer=Pick<Prisma.TransactionClient,'$queryRaw'|'$executeRaw'>;
type ClaimRow={actorUserId:string;requestKey:string;payloadHash:string;status:string;identity:GroupCreationIdentity;receipt:GroupReceipt|null;completedAt:Date|null};
export type GroupClaim={kind:'CLAIMED';claimToken:string}|{kind:'CONFLICT'|'IN_PROGRESS'|'VERIFY_RECEIPT'|'REVIEW_REQUIRED'};
export type GroupReceiptLookup={status:'NOT_FOUND'|'IN_PROGRESS'|'REVIEW_REQUIRED'}|GroupReceipt;
export class GroupLedgerError extends Error {
  constructor(readonly code:'INVALID_REQUEST'|'STORE_UNAVAILABLE'|'COMPLETION_REJECTED'){
    super(code);this.name='GroupLedgerError';
  }
}

async function readClaim(db:Reader,actor:string,key:string):Promise<ClaimRow|null>{
  const rows=await db.$queryRaw<ClaimRow[]>`
    SELECT actor_user_id AS "actorUserId", request_key::text AS "requestKey",
      payload_hash AS "payloadHash", status, identity, receipt, completed_at AS "completedAt"
    FROM public.roleplay_group_creation_requests
    WHERE actor_user_id=${actor} AND request_key=${key}::uuid
  `;
  if(rows.length>1) throw new GroupLedgerError('STORE_UNAVAILABLE');
  return rows[0]??null;
}
function normalize(identity:GroupCreationIdentity):GroupCreationIdentity{
  try{return normalizeGroupCreationIdentity(identity);}
  catch{throw new GroupLedgerError('INVALID_REQUEST');}
}
function sameIdentity(a:GroupCreationIdentity,b:GroupCreationIdentity):boolean{
  try{return JSON.stringify(normalize(a))===JSON.stringify(normalize(b));}catch{return false;}
}

/** Experimental only. Requires authenticated actor, verified content and a
 * deployed/verified schema. Only a newly inserted claim permits first upload.
 * A caller recovering an uncertain request must use the read-only lookup. */
export async function claimGroupCreation(db:Reader,input:GroupCreationIdentity):Promise<GroupClaim>{
  const identity=normalize(input);
  const token=randomUUID();
  try{
    const rows=await db.$queryRaw<{claimToken:string}[]>`
      INSERT INTO public.roleplay_group_creation_requests(actor_user_id,request_key,payload_hash,identity,claim_token)
      VALUES (${identity.actorUserId},${identity.requestKey}::uuid,${identity.payloadHash},${JSON.stringify(identity)}::jsonb,${token}::uuid)
      ON CONFLICT (actor_user_id,request_key) DO NOTHING
      RETURNING claim_token::text AS "claimToken"
    `;
    if(rows.length===1&&rows[0].claimToken===token) return {kind:'CLAIMED',claimToken:token};
    if(rows.length!==0) throw new GroupLedgerError('STORE_UNAVAILABLE');
    const existing=await readClaim(db,identity.actorUserId,identity.requestKey);
    const kind=decideExistingGroupClaim(identity,existing);
    if(existing&&kind!=='CONFLICT'&&!sameIdentity(identity,existing.identity)) return {kind:'REVIEW_REQUIRED'};
    return {kind};
  }catch{throw new GroupLedgerError('STORE_UNAVAILABLE');}
}

/** Caller MUST invoke within the SAME transaction that creates sessions,
 * after locking recipients and reading real session evidence from that
 * transaction. A failed CAS must abort the entire publication transaction.
 * Token is server-private; never return it to the browser or log it. */
export async function completeGroupCreationInTransaction(
  tx:Writer,input:GroupCreationIdentity,claimToken:string,
  outcomes:readonly GroupRecipientOutcome[],sessions:readonly GroupSessionEvidence[],
):Promise<GroupReceipt>{
  const identity=normalize(input);
  let receipt:GroupReceipt;
  try{
    parseRoleplayReceiptRequest({requestKey:claimToken});
    receipt=buildGroupReceipt(identity,outcomes,sessions);
  }catch{throw new GroupLedgerError('COMPLETION_REJECTED');}
  try{
    const count=await tx.$executeRaw`
      UPDATE public.roleplay_group_creation_requests
      SET status=${receipt.status},receipt=${JSON.stringify(receipt)}::jsonb,completed_at=CURRENT_TIMESTAMP
      WHERE actor_user_id=${identity.actorUserId} AND request_key=${identity.requestKey}::uuid
        AND payload_hash=${identity.payloadHash} AND identity=${JSON.stringify(identity)}::jsonb
        AND claim_token=${claimToken}::uuid AND status='IN_PROGRESS'
    `;
    if(count!==1) throw new GroupLedgerError('COMPLETION_REJECTED');
    return receipt;
  }catch(error){
    if(error instanceof GroupLedgerError) throw error;
    throw new GroupLedgerError('STORE_UNAVAILABLE');
  }
}

/** Use a consistent read snapshot, after authenticating the actor. The
 * evidence loader must read only these session IDs within the same snapshot.
 * The result never authorizes another upload, including NOT_FOUND. */
export async function lookupGroupCreationReceipt(
  db:Reader,actor:string,key:string,
  loadSessions:(ids:readonly string[])=>Promise<readonly GroupSessionEvidence[]>,
):Promise<GroupReceiptLookup>{
  if(typeof actor!=='string'||!actor.trim()||actor.length>256) throw new GroupLedgerError('INVALID_REQUEST');
  try{parseRoleplayReceiptRequest({requestKey:key});}catch{throw new GroupLedgerError('INVALID_REQUEST');}
  const row=await readClaim(db,actor,key).catch(()=>{throw new GroupLedgerError('STORE_UNAVAILABLE');});
  if(!row) return {status:'NOT_FOUND'};
  if(row.actorUserId!==actor||row.requestKey!==key) return {status:'REVIEW_REQUIRED'};
  let identity:GroupCreationIdentity;
  try{identity=normalize(row.identity);}catch{return {status:'REVIEW_REQUIRED'};}
  if(identity.actorUserId!==actor||identity.requestKey!==key||identity.payloadHash!==row.payloadHash) return {status:'REVIEW_REQUIRED'};
  if(row.status==='IN_PROGRESS') return row.receipt===null&&row.completedAt===null?{status:'IN_PROGRESS'}:{status:'REVIEW_REQUIRED'};
  if(!['COMPLETED','NO_CREATIONS'].includes(row.status)||!row.receipt||
    !(row.completedAt instanceof Date)||!Number.isFinite(row.completedAt.getTime())||
    !Array.isArray(row.receipt.recipients)||row.receipt.recipients.length!==identity.recipientIds.length) return {status:'REVIEW_REQUIRED'};
  // Validate shape and scope before using any persisted session IDs in a read.
  const ids:string[]=[];
  const recipients=new Set<number>();
  for(const result of row.receipt.recipients){
    if(!result||!identity.recipientIds.includes(result.recipientId)||recipients.has(result.recipientId)) return {status:'REVIEW_REQUIRED'};
    recipients.add(result.recipientId);
    if(result.status==='created'){
      if(typeof result.sessionId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(result.sessionId)||ids.includes(result.sessionId)) return {status:'REVIEW_REQUIRED'};
      ids.push(result.sessionId);
    }else if(!['blocked','unavailable'].includes(result.status)||'sessionId' in result) return {status:'REVIEW_REQUIRED'};
  }
  // Even a zero-creations receipt must prove that its origin has no sessions.
  let sessions:readonly GroupSessionEvidence[];
  try{sessions=await loadSessions(ids);}
  catch(error){
    if(error instanceof GroupLedgerError&&error.code==='COMPLETION_REJECTED') return {status:'REVIEW_REQUIRED'};
    throw new GroupLedgerError('STORE_UNAVAILABLE');
  }
  try{
    const result=buildGroupReceipt(identity,row.receipt.recipients,sessions);
    if(result.status!==row.status||result.status!==row.receipt.status||
      result.requestedCount!==row.receipt.requestedCount||result.createdCount!==row.receipt.createdCount||
      result.skippedCount!==row.receipt.skippedCount||result.unavailableCount!==row.receipt.unavailableCount||
      result.scenarioCount!==row.receipt.scenarioCount) return {status:'REVIEW_REQUIRED'};
    return result;
  }catch{return {status:'REVIEW_REQUIRED'};}
}
