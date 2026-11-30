import 'server-only';
import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {TranscriptionError,type Transcript} from './groq';
import {validateChunkPlan,PCM_SAMPLE_RATE,type ChunkPlan} from './chunk-plan';
import {reconstructChunkTranscript} from './chunk-transcript';

type Source={kind:'audio_studio'|'roleplay_response';id:string;sha256:string;pcmSha256:string;language:string;model:'whisper-large-v3-turbo'|'whisper-large-v3'};
type Lease={batchId:string;index:number;token:string};
type FragmentRow={chunk_index:number;start_sample:number;end_sample:number;status:string;result:Transcript|null};
type BatchRow={id:string;total_samples:number;chunk_count:number;pcm_sha256:string;model:Source['model'];language:string};
type Database=Pick<Pool,'connect'|'query'>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha=/^[0-9a-f]{64}$/;
function checkId(id:string){if(!uuid.test(id))throw new TranscriptionError('invalid_batch_id');}
function checkLease(lease:Lease){
  checkId(lease.batchId);
  if(!uuid.test(lease.token)||!Number.isInteger(lease.index)||lease.index<0||lease.index>=240)throw new TranscriptionError('invalid_fragment_lease');
}
function planFrom(batch:BatchRow,rows:FragmentRow[]):ChunkPlan{
  const plan:ChunkPlan={sampleRate:PCM_SAMPLE_RATE,totalSamples:batch.total_samples,chunks:rows.map(row=>({index:row.chunk_index,startSample:row.start_sample,endSample:row.end_sample}))};
  if(rows.length!==batch.chunk_count)throw new TranscriptionError('fragment_plan_mismatch');
  validateChunkPlan(plan);
  return plan;
}
// Internal repository. Callers must authorize the immutable original source
// and verify the exact normalized PCM digest before every dispatch.
export function createFragmentLedger(db:Database){
  async function transaction<T>(work:(client:PoolClient)=>Promise<T>):Promise<T>{
    const client=await db.connect();let discard=false;
    try{
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL statement_timeout = '10s'");
      const result=await work(client);
      await client.query('COMMIT');return result;
    }catch(error){try{await client.query('ROLLBACK');}catch{discard=true;}throw error;}
    finally{client.release(discard);}
  }
  async function lockBatch(client:PoolClient,id:string){
    const [batch]=(await client.query<BatchRow>('SELECT id,total_samples,chunk_count,pcm_sha256,model,language FROM transcription_private.batches WHERE id=$1 FOR UPDATE',[id])).rows;
    if(!batch)throw new TranscriptionError('batch_not_found');
    return batch;
  }
  async function readRows(client:PoolClient,id:string){
    return (await client.query<FragmentRow>('SELECT chunk_index,start_sample,end_sample,status,result FROM transcription_private.fragments WHERE batch_id=$1 ORDER BY chunk_index',[id])).rows;
  }
  return {
    async create(source:Source,plan:ChunkPlan):Promise<string>{
      validateChunkPlan(plan);
      if(!['audio_studio','roleplay_response'].includes(source.kind)||!/^[A-Za-z0-9_-]{1,128}$/.test(source.id)||!sha.test(source.sha256)||!sha.test(source.pcmSha256)||! /^(auto|[a-z]{2})$/.test(source.language)||!['whisper-large-v3-turbo','whisper-large-v3'].includes(source.model))throw new TranscriptionError('invalid_batch_source');
      return transaction(async client=>{
        const [inserted]=(await client.query<{id:string}>(`INSERT INTO transcription_private.batches(id,source_kind,source_id,source_sha256,pcm_sha256,total_samples,chunk_count,language,model)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(source_kind,source_id,source_sha256,pcm_sha256,language,model) DO NOTHING RETURNING id`,
          [randomUUID(),source.kind,source.id,source.sha256,source.pcmSha256,plan.totalSamples,plan.chunks.length,source.language,source.model])).rows;
        if(inserted){
          const rows=plan.chunks.map(c=>({chunk_index:c.index,start_sample:c.startSample,end_sample:c.endSample}));
          const added=await client.query(`INSERT INTO transcription_private.fragments(batch_id,chunk_index,start_sample,end_sample)
            SELECT $1,x.chunk_index,x.start_sample,x.end_sample FROM jsonb_to_recordset($2::jsonb) AS x(chunk_index integer,start_sample integer,end_sample integer)`,[inserted.id,JSON.stringify(rows)]);
          if(added.rowCount!==plan.chunks.length)throw new TranscriptionError('fragment_plan_mismatch');
          return inserted.id;
        }
        const [existing]=(await client.query<{id:string}>(`SELECT id FROM transcription_private.batches
          WHERE source_kind=$1 AND source_id=$2 AND source_sha256=$3 AND pcm_sha256=$4 AND language=$5 AND model=$6`,[source.kind,source.id,source.sha256,source.pcmSha256,source.language,source.model])).rows;
        if(!existing)throw new TranscriptionError('batch_not_found');
        const batch=await lockBatch(client,existing.id);
        const stored=planFrom(batch,await readRows(client,batch.id));
        if(stored.totalSamples!==plan.totalSamples||stored.chunks.some((c,i)=>c.startSample!==plan.chunks[i]?.startSample||c.endSample!==plan.chunks[i]?.endSample)||stored.chunks.length!==plan.chunks.length)
          throw new TranscriptionError('fragment_plan_mismatch');
        return batch.id;
      });
    },
    async claim(batchId:string,verifiedPcmSha256:string){
      checkId(batchId);
      if(!sha.test(verifiedPcmSha256))throw new TranscriptionError('invalid_pcm_digest');
      return transaction(async client=>{
        const batch=await lockBatch(client,batchId);
        if(batch.pcm_sha256!==verifiedPcmSha256)throw new TranscriptionError('pcm_revision_changed');
        await client.query(`UPDATE transcription_private.fragments SET status='REVIEW_REQUIRED',lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
          WHERE batch_id=$1 AND status='PROCESSING' AND lease_until<=statement_timestamp()`,[batchId]);
        // The first unfinished fragment controls progress. An uncertain outcome
        // blocks the batch rather than resending or skipping an interval.
        const [row]=(await client.query<{chunk_index:number;start_sample:number;end_sample:number;status:string;ready:boolean}>(`SELECT chunk_index,start_sample,end_sample,status,available_at<=statement_timestamp() AS ready
          FROM transcription_private.fragments WHERE batch_id=$1 AND status<>'COMPLETED' ORDER BY chunk_index LIMIT 1 FOR UPDATE`,[batchId])).rows;
        if(!row||!row.ready||!['PENDING','WAITING_QUOTA'].includes(row.status))return null;
        const token=randomUUID();
        const result=await client.query(`UPDATE transcription_private.fragments SET status='PROCESSING',lease_token=$3,lease_until=statement_timestamp()+interval '5 minutes',updated_at=statement_timestamp()
          WHERE batch_id=$1 AND chunk_index=$2 AND status IN ('PENDING','WAITING_QUOTA')`,[batchId,row.chunk_index,token]);
        if(result.rowCount!==1)throw new TranscriptionError('fragment_claim_conflict');
        return {batchId,index:row.chunk_index,token,startSample:row.start_sample,endSample:row.end_sample,model:batch.model,language:batch.language};
      });
    },
    async confirmDispatch(lease:Lease){
      checkLease(lease);
      // Require enough remaining lease time for the bounded provider call.
      const result=await db.query(`SELECT 1 FROM transcription_private.fragments
        WHERE batch_id=$1 AND chunk_index=$2 AND lease_token=$3 AND status='PROCESSING'
        AND lease_until>statement_timestamp()+interval '2 minutes'`,[lease.batchId,lease.index,lease.token]);
      return result.rowCount===1;
    },
    async complete(lease:Lease,transcript:Transcript,provider:string){
      checkLease(lease);
      if(provider!=='groq'||typeof transcript.text!=='string'||!Array.isArray(transcript.segments))throw new TranscriptionError('invalid_fragment_result');
      const result=JSON.stringify({text:transcript.text,segments:transcript.segments});
      if(Buffer.byteLength(result,'utf8')>450000)throw new TranscriptionError('fragment_result_too_large');
      return transaction(async client=>{
        await lockBatch(client,lease.batchId);
        const [row]=(await client.query<{start_sample:number;end_sample:number}>(`SELECT start_sample,end_sample FROM transcription_private.fragments
          WHERE batch_id=$1 AND chunk_index=$2 AND lease_token=$3 AND status='PROCESSING' AND lease_until>statement_timestamp() FOR UPDATE`,[lease.batchId,lease.index,lease.token])).rows;
        if(!row)return false;
        const totalSamples=row.end_sample-row.start_sample;
        reconstructChunkTranscript({sampleRate:PCM_SAMPLE_RATE,totalSamples,chunks:[{index:0,startSample:0,endSample:totalSamples}]},[{index:0,transcript}]);
        return (await client.query(`UPDATE transcription_private.fragments SET status='COMPLETED',provider='groq',result=$4::jsonb,lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
          WHERE batch_id=$1 AND chunk_index=$2 AND lease_token=$3 AND status='PROCESSING' AND lease_until>statement_timestamp()`,[lease.batchId,lease.index,lease.token,result])).rowCount===1;
      });
    },
    async deferLocalQuota(lease:Lease){
      checkLease(lease);
      // Only a trusted pre-dispatch denial is eligible for automatic deferral.
      return (await db.query(`UPDATE transcription_private.fragments SET status='WAITING_QUOTA',available_at=statement_timestamp()+interval '5 minutes',lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
        WHERE batch_id=$1 AND chunk_index=$2 AND lease_token=$3 AND status='PROCESSING' AND lease_until>statement_timestamp()`,[lease.batchId,lease.index,lease.token])).rowCount===1;
    },
    async requireReview(lease:Lease){
      checkLease(lease);
      return (await db.query(`UPDATE transcription_private.fragments SET status='REVIEW_REQUIRED',lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
        WHERE batch_id=$1 AND chunk_index=$2 AND lease_token=$3 AND status='PROCESSING' AND lease_until>statement_timestamp()`,[lease.batchId,lease.index,lease.token])).rowCount===1;
    },
    async reconstruct(batchId:string){
      checkId(batchId);
      return transaction(async client=>{
        const batch=await lockBatch(client,batchId);
        const rows=await readRows(client,batchId);
        const plan=planFrom(batch,rows);
        if(rows.some(row=>row.status!=='COMPLETED'||!row.result))return null;
        // Aggregate cap before reconstruction limits accidental memory growth.
        if(rows.reduce((sum,row)=>sum+Buffer.byteLength(JSON.stringify(row.result),'utf8'),0)>2000000)throw new TranscriptionError('batch_result_too_large');
        return reconstructChunkTranscript(plan,rows.map(row=>({index:row.chunk_index,transcript:row.result!})));
      });
    },
  };
}
