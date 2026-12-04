import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { MAX_CUSTOM_ROLEPLAY_RECIPIENTS, MAX_CUSTOM_ROLEPLAY_RECIPIENT_ID } from './custom-recipient-selection';
import { ROLEPLAY_MAX_SCENARIOS } from '@/lib/roleplay-limits';
import { GroupLedgerError, lookupGroupCreationReceipt, type GroupReceiptLookup } from './group-creation-ledger';
import type { GroupSessionEvidence } from './group-creation-contract';
import { parseRoleplayReceiptRequest } from './creation-receipt';

type Reader=Pick<Prisma.TransactionClient,'$queryRaw'>;
type EvidenceRow={
  sessionId:string;candidateId:number|null;interpreterId:number|null;
  originActor:string;originKey:string;
  bindingSessionId:string|null;bindingCandidateId:number|null;bindingInterpreterId:number|null;
  versionId:string|null;partNumber:number|null;partDigest:string|null;sealed:boolean|null;
  verifiedPartDigest:string|null;
  scenarioCount:number;distinctOrders:number;firstOrder:number|null;lastOrder:number|null;
};
const SESSION_ID=/^[a-zA-Z0-9_-]{1,128}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const validOwner=(value:unknown):boolean=>value===null||
  (typeof value==='number'&&Number.isInteger(value)&&value>0&&value<=MAX_CUSTOM_ROLEPLAY_RECIPIENT_ID);

/** Experimental. Requires the verified staged registry even for non-project
 * receipts: a missing registry must not be interpreted as no binding.
 * All rows come from the supplied transaction, never from request metadata.
 * No audio, names, invitation tokens or QA contents are read. */
export async function loadGroupSessionEvidence(tx:Reader,actor:string,key:string,ids:readonly string[]):Promise<GroupSessionEvidence[]>{
  if(typeof actor!=='string'||!actor.trim()||actor.length>256) throw new GroupLedgerError('INVALID_REQUEST');
  try{parseRoleplayReceiptRequest({requestKey:key});}catch{throw new GroupLedgerError('INVALID_REQUEST');}
  if(!Array.isArray(ids)||ids.length>MAX_CUSTOM_ROLEPLAY_RECIPIENTS||
    ids.some(id=>typeof id!=='string'||!SESSION_ID.test(id))||new Set(ids).size!==ids.length)
    throw new GroupLedgerError('INVALID_REQUEST');
  const rows=await tx.$queryRaw<EvidenceRow[]>`
    SELECT s.id AS "sessionId", s.recruitment_candidate_id AS "candidateId",
      s.interpreter_id AS "interpreterId", s.group_actor_user_id AS "originActor",
      s.group_request_key::text AS "originKey", a.session_id AS "bindingSessionId",
      a.candidate_id AS "bindingCandidateId", a.interpreter_id AS "bindingInterpreterId",
      a.version_id::text AS "versionId", a.part_number AS "partNumber",
      a.part_digest AS "partDigest", v.sealed, p.part_digest AS "verifiedPartDigest",
      counts.scenario_count AS "scenarioCount", counts.distinct_orders AS "distinctOrders",
      counts.first_order AS "firstOrder", counts.last_order AS "lastOrder"
    FROM public.roleplay_sessions s
    LEFT JOIN public.roleplay_project_assignments a ON a.session_id=s.id
    LEFT JOIN public.roleplay_project_versions v ON v.id=a.version_id
    LEFT JOIN public.roleplay_project_parts p ON p.version_id=a.version_id AND p.part_number=a.part_number
    CROSS JOIN LATERAL (
      SELECT count(*)::integer AS scenario_count, count(DISTINCT r."order")::integer AS distinct_orders,
        min(r."order") AS first_order, max(r."order") AS last_order
      FROM public.roleplay_scenarios r WHERE r.session_id=s.id
    ) counts
    WHERE s.group_actor_user_id=${actor} AND s.group_request_key=${key}::uuid
    ORDER BY s.id
    LIMIT ${MAX_CUSTOM_ROLEPLAY_RECIPIENTS+1}
  `;
  const seen=new Set<string>();
  const evidence:GroupSessionEvidence[]=[];
  for(const row of rows){
    if(!row||row.originActor!==actor||row.originKey!==key||!ids.includes(row.sessionId)||seen.has(row.sessionId))
      throw new GroupLedgerError('COMPLETION_REJECTED');
    seen.add(row.sessionId);
    if(!validOwner(row.candidateId)||!validOwner(row.interpreterId)||
      (row.candidateId===null&&row.interpreterId===null)||
      !Number.isInteger(row.scenarioCount)||row.scenarioCount<1||row.scenarioCount>ROLEPLAY_MAX_SCENARIOS||
      row.distinctOrders!==row.scenarioCount||row.firstOrder!==0||row.lastOrder!==row.scenarioCount-1) return [];
    let projectPart:GroupSessionEvidence['projectPart']=null;
    if(row.bindingSessionId===null){
      if([row.bindingCandidateId,row.bindingInterpreterId,row.versionId,row.partNumber,row.partDigest,row.sealed,row.verifiedPartDigest].some(value=>value!==null)) return [];
    }else{
      if(row.bindingSessionId!==row.sessionId||!validOwner(row.bindingCandidateId)||!validOwner(row.bindingInterpreterId)||
        (row.candidateId!==null
          ? row.bindingCandidateId!==row.candidateId||row.bindingInterpreterId!==null
          : row.bindingCandidateId!==null||row.bindingInterpreterId!==row.interpreterId)||
        typeof row.versionId!=='string'||!UUID.test(row.versionId)||row.sealed!==true||
        typeof row.partNumber!=='number'||!Number.isInteger(row.partNumber)||row.partNumber<1||row.partNumber>500||
        typeof row.partDigest!=='string'||!DIGEST.test(row.partDigest)||row.partDigest!==row.verifiedPartDigest) return [];
      projectPart={versionId:row.versionId,partNumber:row.partNumber,partDigest:row.partDigest};
    }
    evidence.push({sessionId:row.sessionId,candidateId:row.candidateId,interpreterId:row.interpreterId,projectPart,scenarioCount:row.scenarioCount});
  }
  // No partial evidence: a deleted or altered session prevents confirmation.
  if(evidence.length!==ids.length) throw new GroupLedgerError('COMPLETION_REJECTED');
  return evidence;
}

/** Future authenticated service entrypoint. One read-only repeatable-read
 * transaction owns both the ledger lookup and session evidence. No route or
 * feature flag invokes this function. A verified receipt proves recorded
 * creation, NOT current availability, Storage bytes or QA approval. */
export async function recoverGroupReceiptSnapshot(
  db:Pick<PrismaClient,'$transaction'>,actor:string,key:string,
):Promise<GroupReceiptLookup>{
  try{
    return await db.$transaction(async tx=>{
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return lookupGroupCreationReceipt(tx,actor,key,ids=>loadGroupSessionEvidence(tx,actor,key,ids));
    },{isolationLevel:'RepeatableRead'});
  }catch(error){
    if(error instanceof GroupLedgerError) throw error;
    throw new GroupLedgerError('STORE_UNAVAILABLE');
  }
}
