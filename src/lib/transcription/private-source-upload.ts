import 'server-only';
import {createHash} from 'node:crypto';
import type {Pool} from 'pg';
import {TranscriptionError} from './groq';
import type {LocalAudioFormat} from './local-decoder';
import {STUDIO_SOURCE_MAX_BYTES,STUDIO_SOURCE_MIME,STUDIO_TRANSCRIPTION_BUCKET,studioSourcePath,validStudioBucket,verifyStagedStudioSource} from './private-source';
import {createTranscriptionJobs} from './jobs';

type Env=Record<string,string|undefined>;
type Actor={userId:string;role:string};
type Reader=Parameters<typeof verifyStagedStudioSource>[1];
type Storage=Omit<Reader,'from'>&{from(id:string):ReturnType<Reader['from']>&{
  upload(path:string,body:Blob,options:{upsert:false;contentType:string;cacheControl:string}):Promise<{data:{path:string}|null;error:unknown}>;
}};
type Input={id:string;audio:Blob;format:LocalAudioFormat;syntheticConfirmed:boolean};
const MAX_BUDGET=128*1024*1024;
const MAX_OBJECTS=8;
export function readStudioStorageBudget(env:Env){
  const raw=env.TRANSCRIPTION_STORAGE_BUDGET_BYTES;
  if(!raw||!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)<1||Number(raw)>MAX_BUDGET)
    throw new TranscriptionError('storage_budget_unconfirmed');
  return Number(raw);
}

// Every reservation counts, including expired, revoked and ambiguous uploads.
// Never release budget just because a manifest expired or a request failed.
export async function uploadPrivateStudioSource(db:Pick<Pool,'connect'|'query'>,storage:Storage,projectUrl:string,
  actor:Actor,input:Input,env:Env=process.env,signal?:AbortSignal,fetcher:typeof fetch=fetch){
  if(env.TRANSCRIPTION_PRIVATE_SOURCE_ENABLED!=='true'||env.TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED!=='true'||
    env.TRANSCRIPTION_STORAGE_APPROVED!=='true'||env.TRANSCRIPTION_STORAGE_MAINTENANCE==='true'||actor.role!=='admin'||!actor.userId||actor.userId.length>128||
    input.syntheticConfirmed!==true||signal?.aborted||!Object.hasOwn(STUDIO_SOURCE_MIME,input.format)||
    input.audio.size<1||input.audio.size>STUDIO_SOURCE_MAX_BYTES)
    throw new TranscriptionError('studio_upload_blocked');
  const budget=readStudioStorageBudget(env);
  try{
    const origin=new URL(projectUrl);
    if(origin.protocol!=='https:'||origin.username||origin.password||origin.search||origin.hash)throw Error();
    const sha256=createHash('sha256').update(Buffer.from(await input.audio.arrayBuffer())).digest('hex');
    const source={id:input.id,format:input.format,byte_count:input.audio.size,sha256};
    const path=studioSourcePath(source);
    const bucket=await storage.getBucket(STUDIO_TRANSCRIPTION_BUCKET);
    if(bucket.error||!validStudioBucket(bucket.data)||signal?.aborted)throw Error();
    const client=await db.connect();let discard=false;
    try{
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL statement_timeout = '10s'");
      await client.query('SELECT pg_advisory_xact_lock(194,202611302)');
      const reservation=await client.query(`INSERT INTO transcription_private.studio_sources(id,owner_id,format,byte_count,sha256,synthetic_confirmed,expires_at)
        SELECT $1,$2,$3,$4::integer,$5,true,statement_timestamp()+interval '24 hours'
        FROM (SELECT COALESCE(SUM(byte_count),0) AS bytes,COUNT(*) AS objects FROM transcription_private.studio_sources WHERE released_at IS NULL) usage
        WHERE usage.bytes+$4::integer<=$6::bigint AND usage.objects<$7::integer
        ON CONFLICT(id) DO NOTHING RETURNING id`,[source.id,actor.userId,source.format,source.byte_count,source.sha256,budget,MAX_OBJECTS]);
      if(reservation.rowCount!==1)throw new TranscriptionError('storage_reservation_denied');
      await client.query('COMMIT');
    }catch(error){try{await client.query('ROLLBACK');}catch{discard=true;}throw error;}
    finally{client.release(discard);}
    if(signal?.aborted)throw Error();
    // No overwrite or retry. Failure may mean the object exists; keep STAGED.
    const uploaded=await storage.from(STUDIO_TRANSCRIPTION_BUCKET).upload(path,input.audio,{upsert:false,contentType:STUDIO_SOURCE_MIME[input.format],cacheControl:'0'});
    if(uploaded.error||uploaded.data?.path!==path||signal?.aborted)throw Error();
    await verifyStagedStudioSource(db,storage,projectUrl,actor,input.id,env,signal,fetcher);
    const ready=await db.query(`UPDATE transcription_private.studio_sources SET status='READY'
      WHERE id=$1 AND owner_id=$2 AND status='STAGED' AND expires_at>statement_timestamp() AND sha256=$3 AND byte_count=$4 AND format=$5`,
      [source.id,actor.userId,source.sha256,source.byte_count,source.format]);
    if(ready.rowCount!==1)throw Error();
    // Durable hand-off to the service worker. The unique (kind,id,sha256) key
    // makes repeated notifications idempotent; no session or client URL is used.
    await createTranscriptionJobs(db).enqueue({kind:'audio_studio',id:source.id,sha256:source.sha256});
    return {id:source.id,status:'READY' as const};
  }catch(error){
    if(error instanceof TranscriptionError&&error.code==='storage_reservation_denied')throw error;
    throw new TranscriptionError('studio_upload_unconfirmed');
  }
}
