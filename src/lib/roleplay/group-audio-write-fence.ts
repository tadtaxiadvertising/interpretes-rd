import 'server-only';
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { planGroupAudioVerification,type GroupAudioVerificationInput,type GroupAudioObject,type GroupAudioReadPort } from './group-audio-verification';
import { verifyDecodedClinicalAudio } from './direct-upload-audio-decoder';

// A transaction client intentionally does not satisfy this type. The INSERT
// must commit before any network I/O, not roll back with a later failure.
type Store=Pick<PrismaClient,'$queryRaw'|'$transaction'>;
export type GroupAudioWritePort=GroupAudioReadPort&{
  /** One provider attempt, upsert=false. Never internally retry or overwrite.
   * No arbitrary browser URL, path, credentials or redirect is permitted. */
  writeIfAbsent(path:string,bytes:Uint8Array,mime:string,signal:AbortSignal):Promise<void>;
};
export class GroupAudioWriteError extends Error{
  constructor(readonly code:'INVALID_REQUEST'|'WRITE_CLAIM_UNAVAILABLE'|'AUDIO_UNVERIFIED'){
    super(code);this.name='GroupAudioWriteError';
  }
}

type Plan=ReturnType<typeof planGroupAudioVerification>;

async function requireExistingFence(db:Store,planned:Plan,item:GroupAudioObject,order:number){
  const {identity,claimToken}=planned;
  try{
    const previous=await db.$queryRaw<{order:number}[]>`
      SELECT w.slot_order AS "order" FROM public.roleplay_group_audio_write_claims w
      JOIN public.roleplay_group_creation_requests c USING(actor_user_id,request_key)
      WHERE w.actor_user_id=${identity.actorUserId} AND w.request_key=${identity.requestKey}::uuid
        AND w.slot_order=${order}::integer AND w.object_path=${item.path} AND w.mime=${item.mime}
        AND w.size_bytes=${item.sizeBytes}::integer AND w.sha256=${item.sha256}
        AND w.payload_hash=${identity.payloadHash} AND c.payload_hash=w.payload_hash
        AND c.identity=${JSON.stringify(identity)}::jsonb AND c.claim_token=${claimToken}::uuid AND c.status='IN_PROGRESS'
    `;
    if(previous.length!==1||previous[0].order!==order) throw new Error();
  }catch{throw new GroupAudioWriteError('WRITE_CLAIM_UNAVAILABLE');}
}

async function verifyObject(port:GroupAudioReadPort,item:GroupAudioObject,signal?:AbortSignal):Promise<GroupAudioObject>{
  if(signal?.aborted) throw new GroupAudioWriteError('AUDIO_UNVERIFIED');
  try{
    const downloadSignal=AbortSignal.any([AbortSignal.timeout(60_000),...(signal?[signal]:[])]);
    const stream=await port.read(item.path,downloadSignal);
    const actual=await verifyDecodedClinicalAudio(stream,item,downloadSignal,signal);
    if(signal?.aborted||actual.sizeBytes!==item.sizeBytes||actual.sha256!==item.sha256) throw new Error();
    return {...item,sizeBytes:actual.sizeBytes,sha256:actual.sha256};
  }catch{throw new GroupAudioWriteError('AUDIO_UNVERIFIED');}
}

/** Experimental per-object write fence. A losing caller may read and verify
 * an existing object, never write again. An absent object after a committed
 * claim requires reconciliation, even if the provider never received bytes.
 * Caller supplies authenticated identity, canonical intent, verified schema
 * and a trusted provider port. No database transaction spans network I/O. */
export async function writeGroupAudioSlotOnce(db:Store,port:GroupAudioWritePort,input:GroupAudioVerificationInput,
  order:number,source:Uint8Array,signal?:AbortSignal):Promise<GroupAudioObject>{
  let planned:ReturnType<typeof planGroupAudioVerification>;
  let bytes:Buffer;
  try{
    planned=planGroupAudioVerification(input);
    const item=planned.objects[order];
    if(!Number.isSafeInteger(order)||order<0||!item||
      !ArrayBuffer.isView(source)||Object.prototype.toString.call(source)!=='[object Uint8Array]'||
      source.byteLength!==item.sizeBytes) throw new Error();
    // Copy only one bounded file. Prevent caller mutation after hashing.
    bytes=Buffer.from(source);
    if(createHash('sha256').update(bytes).digest('hex')!==item.sha256) throw new Error();
  }catch{throw new GroupAudioWriteError('INVALID_REQUEST');}
  const {identity,claimToken,objects}=planned;
  const item=objects[order];
  if(signal?.aborted) throw new GroupAudioWriteError('AUDIO_UNVERIFIED');
  let won=false;
  try{
    const claimed=await db.$queryRaw<{order:number}[]>`
      INSERT INTO public.roleplay_group_audio_write_claims
        (actor_user_id,request_key,slot_order,object_path,mime,size_bytes,sha256,payload_hash)
      SELECT actor_user_id,request_key,${order}::integer,${item.path},${item.mime},${item.sizeBytes}::integer,${item.sha256},payload_hash
      FROM public.roleplay_group_creation_requests
      WHERE actor_user_id=${identity.actorUserId} AND request_key=${identity.requestKey}::uuid
        AND payload_hash=${identity.payloadHash} AND identity=${JSON.stringify(identity)}::jsonb
        AND claim_token=${claimToken}::uuid AND status='IN_PROGRESS'
      ON CONFLICT (actor_user_id,request_key,slot_order) DO NOTHING
      RETURNING slot_order AS "order"
    `;
    if(claimed.length===1&&claimed[0].order===order) won=true;
    else if(claimed.length===0){
      await requireExistingFence(db,planned,item,order);
    }else throw new Error();
  }catch{throw new GroupAudioWriteError('WRITE_CLAIM_UNAVAILABLE');}
  if(signal?.aborted) throw new GroupAudioWriteError('AUDIO_UNVERIFIED');
  if(won){
    try{
      const writeSignal=AbortSignal.any([AbortSignal.timeout(60_000),...(signal?[signal]:[])]);
      await port.writeIfAbsent(item.path,bytes,item.mime,writeSignal);
    }catch{
      // Lost acknowledgement or interrupted transfer: verify only.
      // The durable claim is never released.
    }
  }
  return verifyObject(port,item,signal);
}

/** Recover only an existing fence. No source file, new INSERT or write
 * capability is required. Missing or unverifiable objects stay unresolved. */
export async function recoverGroupAudioSlot(db:Store,port:GroupAudioReadPort,input:GroupAudioVerificationInput,
  order:number,signal?:AbortSignal):Promise<GroupAudioObject>{
  let planned:Plan;
  try{
    planned=planGroupAudioVerification(input);
    if(!Number.isSafeInteger(order)||order<0||!planned.objects[order]) throw new Error();
  }catch{throw new GroupAudioWriteError('INVALID_REQUEST');}
  if(signal?.aborted) throw new GroupAudioWriteError('AUDIO_UNVERIFIED');
  const item=planned.objects[order];
  await requireExistingFence(db,planned,item,order);
  return verifyObject(port,item,signal);
}
