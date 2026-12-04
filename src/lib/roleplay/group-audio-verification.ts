import 'server-only';
import type { Prisma } from '@prisma/client';
import { prepareGroupCreationIdentity,normalizeGroupCreationIdentity,type GroupCreationIdentity,type GroupCreationIntent } from './group-creation-contract';
import { GroupLedgerError } from './group-creation-ledger';
import { groupAudioBatchPath } from './group-audio-batch-path';
import { makePrivateGroupClinicalReference } from './private-clinical-reference';
import { hasExactGroupAudioFences } from './group-audio-fence-evidence';
import { getAdminRoleplayAudioExtension } from './admin-audio-extension';
import { verifyDecodedClinicalAudio } from './direct-upload-audio-decoder';

type Reader=Pick<Prisma.TransactionClient,'$queryRaw'>;
export type GroupAudioVerificationInput={identity:GroupCreationIdentity;intent:GroupCreationIntent;claimToken:string;storageOrigin:string};
export type GroupAudioObject={path:string;url:string;mime:string;sizeBytes:number;sha256:string};
/** Trusted server-only port: read only the requested immutable object from
 * the configured bucket; enforce origin, no redirects and bounded download.
 * Never implement this with an arbitrary URL supplied by the browser. */
export type GroupAudioReadPort={read(path:string,signal:AbortSignal):Promise<ReadableStream<Uint8Array>>};

export class GroupAudioVerificationError extends Error {
  constructor(readonly code:'INVALID_REQUEST'|'CLAIM_UNAVAILABLE'|'AUDIO_UNVERIFIED'){
    super(code);this.name='GroupAudioVerificationError';
  }
}

export function planGroupAudioVerification(input:GroupAudioVerificationInput){
  const identity=normalizeGroupCreationIdentity(input.identity);
  const intent=input.intent;
  if(identity.projectPart!==null||intent.projectPart!==null||intent.content.requiresBilingualOpening!==false||
    intent.content.libraryFingerprint!==null) throw new GroupAudioVerificationError('INVALID_REQUEST');
  const canonical=prepareGroupCreationIdentity(identity.actorUserId,identity.requestKey,intent);
  if(JSON.stringify(canonical)!==JSON.stringify(identity)) throw new GroupAudioVerificationError('INVALID_REQUEST');
  const origin=new URL(input.storageOrigin);
  if(origin.protocol!=='https:'||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)
    throw new GroupAudioVerificationError('INVALID_REQUEST');
  const batch=groupAudioBatchPath(identity,input.claimToken);
  const objects=intent.content.audios.map((audio,index)=>{
    const extension=getAdminRoleplayAudioExtension(audio.mime);
    if(!extension) throw new GroupAudioVerificationError('INVALID_REQUEST');
    const path=batch+'/'+index+'.'+extension;
    return {mime:audio.mime,sizeBytes:audio.sizeBytes,sha256:audio.sha256,path,
      url:makePrivateGroupClinicalReference(path)};
  });
  return {identity,claimToken:input.claimToken,objects};
}

/** Read-only experimental verifier. Requires authenticated admin and a
 * committed winning claim. It never uploads, overwrites, deletes, signs,
 * retries, or publishes. Verification and publication remain separate;
 * immutable-object policy and a durable write fence must prevent TOCTOU. */
export async function verifyGroupAudioBatch(db:Reader,port:GroupAudioReadPort,input:GroupAudioVerificationInput,signal?:AbortSignal):Promise<GroupAudioObject[]>{
  let prepared:ReturnType<typeof planGroupAudioVerification>;
  try{prepared=planGroupAudioVerification(input);}catch{throw new GroupAudioVerificationError('INVALID_REQUEST');}
  const {identity,claimToken,objects}=prepared;
  if(signal?.aborted) throw new GroupAudioVerificationError('AUDIO_UNVERIFIED');
  try{
    const claims=await db.$queryRaw<{ok:number}[]>`
      SELECT 1 AS ok FROM public.roleplay_group_creation_requests
      WHERE actor_user_id=${identity.actorUserId} AND request_key=${identity.requestKey}::uuid
        AND payload_hash=${identity.payloadHash} AND identity=${JSON.stringify(identity)}::jsonb
        AND claim_token=${claimToken}::uuid AND status='IN_PROGRESS'
    `;
    if(claims.length!==1||claims[0].ok!==1) throw new GroupAudioVerificationError('CLAIM_UNAVAILABLE');
    if(!await hasExactGroupAudioFences(db,identity,objects)) throw new GroupAudioVerificationError('CLAIM_UNAVAILABLE');
  }catch{throw new GroupAudioVerificationError('CLAIM_UNAVAILABLE');}
  const result:GroupAudioObject[]=[];
  try{
    for(const item of objects){
      if(signal?.aborted) throw new Error('cancelled');
      const downloadSignal=AbortSignal.any([AbortSignal.timeout(60_000),...(signal?[signal]:[])]);
      const stream=await port.read(item.path,downloadSignal);
      const verified=await verifyDecodedClinicalAudio(stream,item,downloadSignal,signal);
      if(signal?.aborted||verified.sizeBytes!==item.sizeBytes||verified.sha256!==item.sha256) throw new Error('unverified');
      result.push({...item,sizeBytes:verified.sizeBytes,sha256:verified.sha256});
    }
    return result;
  }catch{throw new GroupAudioVerificationError('AUDIO_UNVERIFIED');}
}

/** Only a preparation wrapper; the publisher still rechecks the winning
 * claim in its own transaction. Do not expose the claim token or objects to
 * a browser. No automatic cleanup on an uncertain publication. */
export async function prepareVerifiedGroupPublication(db:Reader,port:GroupAudioReadPort,input:GroupAudioVerificationInput,signal?:AbortSignal){
  const verifiedAudio=await verifyGroupAudioBatch(db,port,input,signal);
  if(signal?.aborted) throw new GroupLedgerError('COMPLETION_REJECTED');
  return {...input,verifiedAudio};
}
