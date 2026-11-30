import type {PoolClient} from 'pg';
import {STUDIO_TRANSCRIPTION_BUCKET,studioSourcePath,validStudioBucket,type StudioSource} from './studio-source-contract';

type Env=Record<string,string|undefined>;
type Database=Pick<PoolClient,'query'>;
type Storage={
  getBucket(id:string):Promise<{data:unknown;error:unknown}>;
  from(id:string):{remove(paths:string[]):Promise<{data:unknown;error:unknown}>};
};
const eligible=`s.status='READY' AND s.released_at IS NULL AND s.synthetic_confirmed
  AND s.expires_at<=statement_timestamp()-interval '24 hours'
  AND NOT EXISTS (SELECT 1 FROM transcription_private.batches b
    JOIN transcription_private.fragments f ON f.batch_id=b.id
    WHERE b.source_kind='audio_studio' AND b.source_id=s.id::text AND f.status<>'COMPLETED')`;

export function cleanupAllowed(env:Env){
  return env.TRANSCRIPTION_STORAGE_CLEANUP_ENABLED==='true'&&env.TRANSCRIPTION_STORAGE_MAINTENANCE==='true'&&
    ['TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED','TRANSCRIPTION_PRIVATE_SOURCE_ENABLED','TRANSCRIPTION_ENABLED','TRANSCRIPTION_WORKER_ENABLED','TRANSCRIPTION_STUDIO_PILOT_ENABLED','TRANSCRIPTION_TEXT_ENABLED'].every(key=>env[key]==='false');
}

// Caller must verify same project, quiescence across replicas, and use a
// dedicated direct/session database connection. No cleanup of uncertain STAGED
// uploads; never infer deletion from expiry or an absent metadata row alone.
export async function cleanupExpiredStudioSource(db:Database,storage:Storage,apply=false,env:Env=process.env){
  if(apply&&!cleanupAllowed(env))throw Error('cleanup_blocked');
  const bucket=await storage.getBucket(STUDIO_TRANSCRIPTION_BUCKET);
  if(bucket.error||!validStudioBucket(bucket.data))throw Error('cleanup_bucket_unverified');
  await db.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try{
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SET LOCAL statement_timeout = '10s'");
    // Shared with upload reservation. Only one object per execution.
    await db.query('SELECT pg_advisory_xact_lock(194,202611302)');
    const [source]=(await db.query<StudioSource>(`SELECT s.id,s.format,s.byte_count,s.sha256 FROM transcription_private.studio_sources s
      WHERE ${eligible} ORDER BY s.expires_at,s.id LIMIT 1 FOR UPDATE OF s`)).rows;
    if(!source){await db.query('COMMIT');return {eligible:0,released:0,bytes:0};}
    const path=studioSourcePath(source);
    if(!apply){await db.query('COMMIT');return {eligible:1,released:0,bytes:source.byte_count};}
    const exists=await db.query<{present:boolean}>(`SELECT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id=$1 AND name=$2) AS present`,[STUDIO_TRANSCRIPTION_BUCKET,path]);
    if(exists.rows[0]?.present!==true)throw Error('cleanup_absence_requires_review');
    const fresh=await storage.getBucket(STUDIO_TRANSCRIPTION_BUCKET);
    if(fresh.error||!validStudioBucket(fresh.data))throw Error('cleanup_bucket_unverified');
    const removed=await storage.from(STUDIO_TRANSCRIPTION_BUCKET).remove([path]);
    if(removed.error||!Array.isArray(removed.data)||removed.data.length!==1||removed.data[0]?.name!==path)throw Error('cleanup_deletion_unconfirmed');
    const absent=await db.query<{absent:boolean}>(`SELECT NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id=$1 AND name=$2) AS absent`,[STUDIO_TRANSCRIPTION_BUCKET,path]);
    if(absent.rows[0]?.absent!==true)throw Error('cleanup_deletion_unconfirmed');
    const updated=await db.query(`UPDATE transcription_private.studio_sources s SET status='REVOKED',released_at=statement_timestamp()
      WHERE s.id=$1 AND s.sha256=$2 AND s.byte_count=$3 AND s.format=$4 AND ${eligible}`,[source.id,source.sha256,source.byte_count,source.format]);
    if(updated.rowCount!==1)throw Error('cleanup_release_unconfirmed');
    await db.query('COMMIT');
    return {eligible:1,released:1,bytes:source.byte_count};
  }catch{
    try{await db.query('ROLLBACK');}catch{/* caller closes dedicated connection */}
    throw Error('cleanup_unconfirmed');
  }
}
