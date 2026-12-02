import 'server-only';
import {createHash} from 'node:crypto';
import {TranscriptionError} from './groq';
import {withDecodedTranscriptionAudio,type LocalAudioFormat} from './local-decoder';
import {createTranscriptionWavChunk} from './chunk-audio';
import type {createFragmentLedger} from './fragment-ledger';
import type {createTranscriptionManager} from './manager';

type Env=Record<string,string|undefined>;
type Ledger=ReturnType<typeof createFragmentLedger>;
type Manager=Pick<ReturnType<typeof createTranscriptionManager>,'transcribe'>;
type Source={audio:Blob;format:LocalAudioFormat;sha256:string};
// A service principal is only supplied by the internal worker, whose deps
// authorize the claimed job lease instead of a user session.
type Actor={userId:string;role:'admin'|'service'};
type Dependencies={
  ledger:Ledger;
  load:(actor:Actor,id:string,signal?:AbortSignal)=>Promise<Source>;
  // Fresh authorization immediately before claim and again before dispatch.
  authorize:(actor:Actor,id:string,sha256:string)=>Promise<boolean>;
  manager:()=>Promise<Manager>;
  decode:typeof withDecodedTranscriptionAudio;
};
export function fragmentProcessingEnabled(env:Env){
  return ['TRANSCRIPTION_ENABLED','TRANSCRIPTION_WORKER_ENABLED','TRANSCRIPTION_FREE_ONLY','GROQ_FREE_TIER_CONFIRMED',
    'GROQ_EXTERNAL_AUDIO_APPROVED','TRANSCRIPTION_PRIVATE_SOURCE_ENABLED','TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED'].every(key=>env[key]==='true')&&
    env.TRANSCRIPTION_STORAGE_MAINTENANCE!=='true';
}
async function digest(blob:Blob,signal?:AbortSignal){
  const hash=createHash('sha256');
  const reader=blob.stream().getReader();
  try{
    for(;;){
      if(signal?.aborted)throw new TranscriptionError('fragment_cancelled');
      const {done,value}=await reader.read();if(done)break;hash.update(value);
    }
    return hash.digest('hex');
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
type Outcome={status:'disabled'|'blocked'}|{status:'idle'|'completed'|'deferred'|'review_required'|'lease_lost';batchId:string};
// Decoding and the provider dispatch are single-flight. Concurrent callers
// wait for their turn instead of being failed by the shared guard; aborted
// signals are rechecked after the wait.
let fragmentQueue:Promise<unknown>=Promise.resolve();
function runExclusive<T>(work:()=>Promise<T>):Promise<T>{
  const result=fragmentQueue.then(work,work);
  fragmentQueue=result.then(()=>undefined,()=>undefined);
  return result;
}

// One fragment per invocation. Never loop or automatically resend. Only
// trusted server callers may supply actor and the immutable source ID.
export async function processStudioFragment(deps:Dependencies,actor:Actor,id:string,language:string,
  env:Env=process.env,signal?:AbortSignal):Promise<Outcome>{
  if(!fragmentProcessingEnabled(env))return {status:'disabled'};
  const model=env.GROQ_TRANSCRIPTION_MODEL??'whisper-large-v3-turbo';
  if((actor.role!=='admin'&&actor.role!=='service')||!actor.userId||! /^(auto|[a-z]{2})$/.test(language)||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)||
    (model!=='whisper-large-v3-turbo'&&model!=='whisper-large-v3')||signal?.aborted)return {status:'blocked'};
  return runExclusive(async()=>{
    if(signal?.aborted)return {status:'blocked'};
    const source=await deps.load(actor,id,signal);
    if(await digest(source.audio,signal)!==source.sha256)throw new TranscriptionError('source_revision_changed');
    return await deps.decode<Outcome>(source.audio,source.format,async({pcm,plan})=>{
      const pcmSha256=await digest(pcm,signal);
      if(signal?.aborted||!await deps.authorize(actor,id,source.sha256))return {status:'blocked'};
      const manager=await deps.manager();
      const batchId=await deps.ledger.create({kind:'audio_studio',id,sha256:source.sha256,pcmSha256,language,model},plan);
      const lease=await deps.ledger.claim(batchId,pcmSha256);
      if(!lease)return {status:'idle',batchId};
      try{
        const chunk=plan.chunks[lease.index];
        if(!chunk||chunk.startSample!==lease.startSample||chunk.endSample!==lease.endSample||
          lease.model!==model||lease.language!==language)throw new TranscriptionError('fragment_plan_mismatch');
        const input=createTranscriptionWavChunk(pcm,plan,lease.index);
        // Materialize only this chunk before dispatch so a file-backed Blob
        // cannot disappear during request body serialization.
        const audio=new Blob([await input.audio.arrayBuffer()],{type:'audio/wav'});
        if(signal?.aborted||!await deps.authorize(actor,id,source.sha256))throw new TranscriptionError('fragment_authorization_lost');
        if(!await deps.ledger.confirmDispatch(lease)||signal?.aborted)throw new TranscriptionError('fragment_lease_lost');
        let result;
        try{
          result=await manager.transcribe({audio,filename:input.filename,language:language==='auto'?undefined:language,signal},input.audioSeconds);
        }catch(error){
          // This code is emitted only by the approved manager after a proven
          // local reservation denial, never by an HTTP 429 or transport error.
          if(error instanceof TranscriptionError&&error.code==='all_local_quotas_exhausted')
            return {status:await deps.ledger.deferLocalQuota(lease)?'deferred':'lease_lost',batchId};
          throw error;
        }
        // Clamp minor Whisper frame-tail overshoot onto the exact decoded chunk boundary.
        const needsClamp=result.segments.some(s=>s.start<input.audioSeconds&&s.end>input.audioSeconds&&s.end<=input.audioSeconds+1.5);
        const normalized=needsClamp
          ?{...result,segments:result.segments.map(s=>s.start<input.audioSeconds&&s.end>input.audioSeconds&&s.end<=input.audioSeconds+1.5
            ?{start:s.start,end:input.audioSeconds,text:s.text}
            :s)}
          :result;
        return {status:await deps.ledger.complete(lease,normalized,result.provider)?'completed':'lease_lost',batchId};
      }catch{
        return {status:await deps.ledger.requireReview(lease)?'review_required':'lease_lost',batchId};
      }
    },signal);
  });
}
