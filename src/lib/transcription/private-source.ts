import 'server-only';
import {createHash} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {resolveSupabaseServerKey} from '@/lib/supabase/admin';
import type {Pool} from 'pg';
import {TranscriptionError} from './groq';

import {STUDIO_TRANSCRIPTION_BUCKET,STUDIO_SOURCE_MIME,studioSourcePath,validStudioBucket,type StudioSource} from './studio-source-contract';
export {STUDIO_TRANSCRIPTION_BUCKET,STUDIO_SOURCE_MAX_BYTES,STUDIO_SOURCE_MIME,studioSourcePath,validStudioBucket} from './studio-source-contract';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Storage={
  getBucket(id:string):Promise<{data:unknown;error:unknown}>;
  from(id:string):{createSignedUrl(path:string,seconds:number):Promise<{data:{signedUrl:string}|null;error:unknown}>};
};
type Actor={userId:string;role:string};
type Env=Record<string,string|undefined>;

// Actor must come from the application's trusted session guard, never request JSON.
// Only a ready, unexpired synthetic manifest owned by this exact administrator
// is eligible. No candidate or existing clinical bucket is ever accessed.
async function readPrivateStudioSource(db:Pick<Pool,'query'>,storage:Storage,projectUrl:string,
  actor:Actor,id:string,status:'READY'|'STAGED',env:Env,signal?:AbortSignal,fetcher:typeof fetch=fetch){
  if(env.TRANSCRIPTION_PRIVATE_SOURCE_ENABLED!=='true'||actor.role!=='admin'||!actor.userId||
    actor.userId.length>128||!uuid.test(id)||signal?.aborted)throw new TranscriptionError('studio_source_unavailable');
  try{
    const [source]=(await db.query<StudioSource>(`SELECT id,format,byte_count,sha256 FROM transcription_private.studio_sources
      WHERE id=$1 AND owner_id=$2 AND status=$3 AND synthetic_confirmed AND expires_at>statement_timestamp()`,[id,actor.userId,status])).rows;
    if(!source||source.id!==id)throw Error();
    const path=studioSourcePath(source);
    const origin=new URL(projectUrl);
    if(origin.protocol!=='https:'||origin.username||origin.password||origin.search||origin.hash)throw Error();
    const bucket=await storage.getBucket(STUDIO_TRANSCRIPTION_BUCKET);
    if(bucket.error||!validStudioBucket(bucket.data)||signal?.aborted)throw Error();
    const signed=await storage.from(STUDIO_TRANSCRIPTION_BUCKET).createSignedUrl(path,120);
    if(signed.error||!signed.data?.signedUrl)throw Error();
    const url=new URL(signed.data.signedUrl);
    if(url.origin!==origin.origin||url.username||url.password||url.hash||
      url.pathname!==origin.pathname.replace(/\/$/,'')+'/storage/v1/object/sign/'+STUDIO_TRANSCRIPTION_BUCKET+'/'+path||
      !url.searchParams.get('token'))throw Error();
    const timeout=AbortSignal.timeout(30_000);
    const requestSignal=signal?AbortSignal.any([signal,timeout]):timeout;
    const response=await fetcher(url,{signal:requestSignal,redirect:'error',cache:'no-store',headers:{'Accept-Encoding':'identity'}});
    const length=response.headers.get('content-length');
    const encoding=response.headers.get('content-encoding');
    if(response.status!==200||!response.body||(encoding&&encoding!=='identity')||
      (length!==null&&(!/^\d+$/.test(length)||Number(length)!==source.byte_count))){
      await response.body?.cancel().catch(()=>{});throw Error();
    }
    const reader=response.body.getReader();
    const buffer=new Uint8Array(source.byte_count);const hash=createHash('sha256');let offset=0;
    try{
      for(;;){
        if(requestSignal.aborted)throw Error();
        const {done,value}=await reader.read();if(done)break;
        if(value.byteLength>buffer.length-offset)throw Error();
        buffer.set(value,offset);hash.update(value);offset+=value.byteLength;
      }
      if(requestSignal.aborted||offset!==buffer.length||hash.digest('hex')!==source.sha256)throw Error();
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    // Recheck authorization and expiry after storage I/O; do not expose the URL.
    const current=await db.query(`SELECT 1 FROM transcription_private.studio_sources
      WHERE id=$1 AND owner_id=$2 AND status=$6 AND synthetic_confirmed AND expires_at>statement_timestamp()
      AND sha256=$3 AND byte_count=$4 AND format=$5`,[id,actor.userId,source.sha256,source.byte_count,source.format,status]);
    if(current.rowCount!==1||signal?.aborted)throw Error();
    return {audio:new Blob([buffer],{type:STUDIO_SOURCE_MIME[source.format]}),format:source.format,sha256:source.sha256};
  }catch{throw new TranscriptionError('studio_source_unavailable');}
}

export function loadPrivateStudioSource(db:Pick<Pool,'query'>,storage:Storage,projectUrl:string,
  actor:Actor,id:string,env:Env=process.env,signal?:AbortSignal,fetcher:typeof fetch=fetch){
  return readPrivateStudioSource(db,storage,projectUrl,actor,id,'READY',env,signal,fetcher);
}

// Internal upload read-back only; a staged object must never be dispatched.
export function verifyStagedStudioSource(db:Pick<Pool,'query'>,storage:Storage,projectUrl:string,
  actor:Actor,id:string,env:Env=process.env,signal?:AbortSignal,fetcher:typeof fetch=fetch){
  if(env.TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED!=='true')throw new TranscriptionError('studio_source_unavailable');
  return readPrivateStudioSource(db,storage,projectUrl,actor,id,'STAGED',env,signal,fetcher);
}

// Server-side factory only. Never return this client or a signed URL to the browser.
export function createStudioSourceStorage(signal?:AbortSignal,env:Env=process.env){
  const projectUrl=env.NEXT_PUBLIC_SUPABASE_URL||env.SUPABASE_URL;
  const keyResult=resolveSupabaseServerKey(env);
  if(!projectUrl||!keyResult.ok)throw new TranscriptionError('studio_source_unavailable');
  const key=keyResult.key;
  const storage=createClient(projectUrl,key,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(input,init)=>{
    const signals=[AbortSignal.timeout(30_000)];if(signal)signals.push(signal);if(init?.signal)signals.push(init.signal);
    return fetch(input,{...init,signal:AbortSignal.any(signals),redirect:'error'});
  }}}).storage;
  return {storage,projectUrl};
}
