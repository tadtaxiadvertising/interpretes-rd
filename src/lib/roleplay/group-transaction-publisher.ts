import 'server-only';
import { createHash,randomBytes,randomUUID } from 'node:crypto';
import type { Prisma,PrismaClient } from '@prisma/client';
import { blockingAssignmentStatuses,bulkCandidateEligibilityScope,candidateAssignmentScope,interpreterAssignmentScope } from '@/lib/roleplay-assignment-ownership';
import { getAdminRoleplayAudioExtension } from './admin-audio-extension';
import { prepareGroupCreationIdentity,normalizeGroupCreationIdentity,type GroupCreationIntent,type GroupCreationIdentity,type GroupRecipientOutcome,type GroupReceipt } from './group-creation-contract';
import { completeGroupCreationInTransaction,GroupLedgerError } from './group-creation-ledger';
import { loadGroupSessionEvidence } from './group-creation-evidence';
import { parseRoleplayReceiptRequest } from './creation-receipt';
import { groupAudioBatchPath } from './group-audio-batch-path';
import { makePrivateGroupClinicalReference } from './private-clinical-reference';
import { hasExactGroupAudioFences } from './group-audio-fence-evidence';

type VerifiedAudio={path:string;url:string;mime:string;sizeBytes:number;sha256:string};
type PublicationInput={
  identity:GroupCreationIdentity;
  claimToken:string;
  intent:GroupCreationIntent;
  /** Trusted server-side references to verified, immutable objects. The
   * caller must verify actual remote bytes and ownership before calling. */
  verifiedAudio:readonly VerifiedAudio[];
  /** Trusted configured Supabase origin, not an HTTP request field. */
  storageOrigin:string;
};
const fail=():never=>{throw new GroupLedgerError('COMPLETION_REJECTED');};

function prepare(input:PublicationInput){
  const identity=normalizeGroupCreationIdentity(input.identity);
  parseRoleplayReceiptRequest({requestKey:input.claimToken});
  const intent=input.intent;
  // First isolated writer deliberately does NOT support project progression,
  // library locks, or opening-required private audio. Never silently downgrade.
  if(identity.projectPart!==null||intent.projectPart!==null||
    intent.content.libraryFingerprint!==null||intent.content.requiresBilingualOpening!==false) return fail();
  const canonical=prepareGroupCreationIdentity(identity.actorUserId,identity.requestKey,intent);
  if(JSON.stringify(canonical)!==JSON.stringify(identity)) return fail();
  let origin:URL;
  try{origin=new URL(input.storageOrigin);}catch{return fail();}
  if(origin.protocol!=='https:'||origin.username||origin.password||
    origin.pathname!=='/'||origin.search||origin.hash) return fail();
  if(!Array.isArray(input.verifiedAudio)||input.verifiedAudio.length!==identity.scenarioCount) return fail();
  const batch=groupAudioBatchPath(identity,input.claimToken);
  for(let i=0;i<input.verifiedAudio.length;i++){
    const audio=input.verifiedAudio[i];
    const digest=intent.content.audios[i];
    if(!audio||!digest||audio.mime!==digest.mime||audio.sizeBytes!==digest.sizeBytes||audio.sha256!==digest.sha256) return fail();
    const extension=getAdminRoleplayAudioExtension(audio.mime);
    if(!extension||audio.path!==batch+'/'+i+'.'+extension) return fail();
    if(audio.url!==makePrivateGroupClinicalReference(audio.path)) return fail();
  }
  const scenarios=intent.content.scenarios.map((s,i)=>({
    order:i,title:s.title.trim(),baseAudioUrl:input.verifiedAudio[i].url,
    durationLimitSec:s.durationLimitSec,scriptPrompt:s.scriptPrompt,
    studioTurn:s.studioTurn??null,studioSpeaker:s.studioSpeaker??null,studioLanguage:s.studioLanguage??null,
    sourceStartSec:s.sourceStartSec??null,sourceEndSec:s.sourceEndSec??null,expectedKeys:[...(s.expectedKeys??[])],
  }));
  return {identity,claimToken:input.claimToken,scenarios,baseAudioPath:input.verifiedAudio[0].url,
    audio:input.verifiedAudio.map(({path,mime,sizeBytes,sha256})=>({path,mime,sizeBytes,sha256}))};
}

/** Experimental first writer. Not invoked by any HTTP route. Requires verified
 * schema, authenticated administrator, a committed winning claim, and verified
 * immutable Storage objects. No uploads, cleanup, notifications or retries occur
 * here. The caller must reconcile uncertain external effects separately. */
export async function publishVerifiedGroupTransaction(db:Pick<PrismaClient,'$transaction'>,input:PublicationInput):Promise<GroupReceipt>{
  let prepared:ReturnType<typeof prepare>;
  try{prepared=prepare(input);}catch{throw new GroupLedgerError('INVALID_REQUEST');}
  const {identity,claimToken,scenarios,baseAudioPath,audio}=prepared;
  const candidate=identity.recipientType==='selected-candidates';
  try{
    return await db.$transaction(async (tx:Prisma.TransactionClient)=>{
      // Same participant keys as individual and bulk creation. Sorted order,
      // no library lock in this pilot. READ COMMITTED sees latest eligibility
      // after waiting; do not take an older repeatable-read snapshot.
      for(const id of identity.recipientIds){
        const lockKey='roleplay:'+(candidate?'candidate':'interpreter')+':'+id;
        await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${lockKey},0))) AS acquired_lock`;
      }
      const claims=await tx.$queryRaw<{ok:number}[]>`
        SELECT 1 AS ok FROM public.roleplay_group_creation_requests
        WHERE actor_user_id=${identity.actorUserId} AND request_key=${identity.requestKey}::uuid
          AND payload_hash=${identity.payloadHash} AND identity=${JSON.stringify(identity)}::jsonb
          AND claim_token=${claimToken}::uuid AND status='IN_PROGRESS'
        FOR UPDATE
      `;
      if(claims.length!==1||claims[0].ok!==1) return fail();
      if(!await hasExactGroupAudioFences(tx,identity,audio)) return fail();
      const outcomes:GroupRecipientOutcome[]=[];
      const sessionIds:string[]=[];
      for(const id of identity.recipientIds){
        const eligible=candidate
          ? await tx.recruitmentCandidate.findFirst({where:{id,...bulkCandidateEligibilityScope()},select:{id:true}})
          : await tx.interpreter.findFirst({where:{id,status:'Activo'},select:{id:true}});
        if(!eligible){outcomes.push({recipientId:id,status:'unavailable'});continue;}
        if(eligible.id!==id) return fail();
        const occupied=await tx.roleplaySession.findFirst({where:{
          ...(candidate?candidateAssignmentScope(id):interpreterAssignmentScope(id)),
          status:{in:blockingAssignmentStatuses(true)},
        },select:{id:true}});
        if(occupied){outcomes.push({recipientId:id,status:'blocked'});continue;}
        const sessionId=randomUUID();
        const rows=await tx.$queryRaw<{id:string}[]>`
          INSERT INTO public.roleplay_sessions
            (id,interpreter_id,recruitment_candidate_id,base_audio_url,base_audio_path,status,
             current_scenario_index,created_at,updated_at,review_priority,group_actor_user_id,group_request_key)
          VALUES (${sessionId},${candidate?null:id},${candidate?id:null},${scenarios[0].baseAudioUrl},${baseAudioPath},
            ${candidate?'DRAFT':'INVITED'}::public."RoleplayStatus",0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,0,
            ${identity.actorUserId},${identity.requestKey}::uuid)
          RETURNING id
        `;
        if(rows.length!==1||rows[0].id!==sessionId) return fail();
        const inserted=await tx.roleplayScenario.createMany({data:scenarios.map(s=>({...s,sessionId}))});
        if(inserted.count!==scenarios.length) return fail();
        if(candidate){
          await tx.roleplayAccess.create({data:{sessionId,
            tokenHash:createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex'),
            inviteCode:randomBytes(12).toString('hex').toUpperCase(),
            expiresAt:new Date(Date.now()+7*24*60*60*1000),
          }});
        }
        sessionIds.push(sessionId);
        outcomes.push({recipientId:id,status:'created',sessionId});
      }
      const evidence=await loadGroupSessionEvidence(tx,identity.actorUserId,identity.requestKey,sessionIds);
      // Do not catch completion errors inside this transaction.
      return completeGroupCreationInTransaction(tx,identity,claimToken,outcomes,evidence);
    },{isolationLevel:'ReadCommitted',timeout:60_000});
  }catch(error){
    if(error instanceof GroupLedgerError) throw error;
    throw new GroupLedgerError('STORE_UNAVAILABLE');
  }
}
