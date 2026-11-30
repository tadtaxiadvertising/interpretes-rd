import 'server-only';
import {createHash} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import type {Pool} from 'pg';
import {TranscriptionError} from './groq';
import type {LocalAudioFormat} from './local-decoder';

export const STUDIO_TRANSCRIPTION_BUCKET='transcription-studio-private';
export const STUDIO_SOURCE_MAX_BYTES=32*1024*1024;
export const STUDIO_SOURCE_MIME={mp3:'audio/mpeg',wav:'audio/wav',flac:'audio/flac',ogg:'audio/ogg',webm:'audio/webm',mp4:'audio/mp4',m4a:'audio/mp4'} as const;
const allowedMimes=new Set<string>(Object.values(STUDIO_SOURCE_MIME));
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Source={id:string;format:LocalAudioFormat;byte_count:number;sha256:string};
type Storage={
  getBucket(id:string):Promise<{data:unknown;error:unknown}>;
  from(id:string):{createSignedUrl(path:string,seconds:number):Promise<{data:{signedUrl:string}|null;error:unknown}>};
};
type Actor={userId:string;role:string};
type Env=Record<string,string|undefined>;

export function validStudioBucket(value:unknown):boolean{
  if(!value||typeof value!=='object')return false;
  const b=value as Record<string,unknown>;
  return b.id===STUDIO_TRANSCRIPTION_BUCKET&&b.name===STUDIO_TRANSCRIPTION_BUCKET&&b.public===false&&
    b.file_size_limit===STUDIO_SOURCE_MAX_BYTES&&Array.isArray(b.allowed_mime_types)&&
    b.allowed_mime_types.length===allowedMimes.size&&new Set(b.allowed_mime_types).size===allowedMimes.size&&
    b.allowed_mime_types.every((x:unknown)=>typeof x==='string'&&allowedMimes.has(x));
}
export function studioSourcePath(source:Source):string{
  if(!uuid.test(source.id)||!Object.hasOwn(STUDIO_SOURCE_MIME,source.format)||!Number.isSafeInteger(source.byte_count)||
    source.byte_count<1||source.byte_count>STUDIO_SOURCE_MAX_BYTES||! /^[a-f0-9]{64}$/.test(source.sha256))
    throw new TranscriptionError('invalid_studio_source');
  return 'synthetic/'+source.id+'/'+source.sha256+'.'+source.format;
}

// Actor must come from the application's trusted session guard, never request JSON.
// Only a ready, unexpired synthetic manifest owned by this exact administrator
// is eligible. No candidate or existing clinical bucket is ever accessed.
async function readPrivateStudioSource(db:Pick<Pool,'query'>,storage:Storage,projectUrl:string,
  actor:Actor,id:string,status:'READY'|'STAGED',env:Env,signal?:AbortSignal,fetcher:typeof fetch=fetch){
  if(env.TRANSCRIPTION_PRIVATE_SOURCE_ENABLED!=='true'||actor.role!=='admin'||!actor.userId||
    actor.userId.length>128||!uuid.test(id)||signal?.aborted)throw new TranscriptionError('studio_source_unavailable');
  try{
    const [source]=(await db.query<Source>(`SELECT id,format,byte_count,sha256 FROM transcription_private.studio_sources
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
  const key=env.SUPABASE_SERVICE_ROLE_KEY;
  if(!projectUrl||!key)throw new TranscriptionError('studio_source_unavailable');
  const storage=createClient(projectUrl,key,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(input,init)=>{
    const signals=[AbortSignal.timeout(30_000)];if(signal)signals.push(signal);if(init?.signal)signals.push(init.signal);
    return fetch(input,{...init,signal:AbortSignal.any(signals),redirect:'error'});
  }}}).storage;
  return {storage,projectUrl};
}
