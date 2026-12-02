import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { TranscriptionError } from './groq';
import type { ManagedTranscript } from './manager';

type Source = { kind: 'roleplay_response' | 'audio_studio'; id: string; sha256: string };
type Lease = { id: string; token: string };
type ClaimedJob = Lease & { source_kind: Source['kind']; source_id: string; source_sha256: string; attempts: number };
type Database = Pick<Pool, 'query'>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxAttempts = 5;

// Internal repository only. Callers must resolve and authorize the immutable
// source revision on the server before enqueueing; never accept a remote URL.
export function createTranscriptionJobs(db: Database) {
  async function update(sql: string, params: unknown[]): Promise<boolean> {
    const result = await db.query(sql, params);
    return result.rowCount === 1;
  }
  function validateLease(lease: Lease) {
    if (!uuid.test(lease.id) || !uuid.test(lease.token)) throw new TranscriptionError('invalid_job_lease');
  }
  return {
    async enqueue(source: Source): Promise<string> {
      if (!['roleplay_response','audio_studio'].includes(source.kind) || !/^[A-Za-z0-9_-]{1,128}$/.test(source.id) || !/^[0-9a-f]{64}$/.test(source.sha256)) {
        throw new TranscriptionError('invalid_job_source');
      }
      // Two statements intentionally: if a concurrent insert wins, a fresh
      // READ COMMITTED statement can see the existing immutable job.
      const inserted = await db.query<{id:string}>(`
        INSERT INTO transcription_private.jobs(id, source_kind, source_id, source_sha256)
        VALUES ($1,$2,$3,$4) ON CONFLICT (source_kind,source_id,source_sha256) DO NOTHING
        RETURNING id`, [randomUUID(),source.kind,source.id,source.sha256]);
      if (inserted.rows[0]) return inserted.rows[0].id;
      const existing = await db.query<{id:string}>(`
        SELECT id FROM transcription_private.jobs
        WHERE source_kind=$1 AND source_id=$2 AND source_sha256=$3`, [source.kind,source.id,source.sha256]);
      if (!existing.rows[0]) throw new TranscriptionError('job_lookup_failed');
      return existing.rows[0].id;
    },
    async recoverExpired(): Promise<number> {
      const result = await db.query(`
        UPDATE transcription_private.jobs
        SET status=CASE WHEN status='PROCESSING' THEN 'REVIEW_REQUIRED'
                        WHEN attempts >= $1 THEN 'FAILED' ELSE 'PENDING' END,
            error_code=CASE WHEN status='PROCESSING' THEN 'dispatch_outcome_unknown'
                            WHEN attempts >= $1 THEN 'attempt_limit' ELSE 'preparation_lease_expired' END,
            lease_token=NULL, lease_until=NULL, updated_at=statement_timestamp()
        WHERE status IN ('PREPARING','PROCESSING') AND lease_until <= statement_timestamp()`, [maxAttempts]);
      return result.rowCount ?? 0;
    },
    async claim(): Promise<ClaimedJob | null> {
      const result = await db.query<ClaimedJob>(`
        WITH candidate AS (
          SELECT id FROM transcription_private.jobs
          WHERE status IN ('PENDING','WAITING_QUOTA') AND attempts < $2
            AND available_at <= statement_timestamp()
          ORDER BY available_at,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1
        )
        UPDATE transcription_private.jobs j
        SET status='PREPARING', lease_token=$1, lease_until=statement_timestamp()+interval '5 minutes',
            attempts=j.attempts+1, error_code=NULL, updated_at=statement_timestamp()
        FROM candidate WHERE j.id=candidate.id
        RETURNING j.id,j.lease_token AS token,j.source_kind,j.source_id,j.source_sha256,j.attempts`, [randomUUID(),maxAttempts]);
      return result.rows[0] ?? null;
    },
    async beginDispatch(lease: Lease): Promise<boolean> {
      validateLease(lease);
      // Commit this state BEFORE any external call. If a worker crashes after
      // this point, the outcome is uncertain and must not be retried blindly.
      return update(`UPDATE transcription_private.jobs SET status='PROCESSING',
        lease_until=statement_timestamp()+interval '5 minutes',updated_at=statement_timestamp()
        WHERE id=$1 AND lease_token=$2 AND status='PREPARING' AND lease_until>statement_timestamp()`, [lease.id,lease.token]);
    },
    async renewLease(lease: Lease): Promise<boolean> {
      validateLease(lease);
      return update(`UPDATE transcription_private.jobs SET lease_until=statement_timestamp()+interval '5 minutes',
        updated_at=statement_timestamp()
        WHERE id=$1 AND lease_token=$2 AND status='PROCESSING' AND lease_until>statement_timestamp()`, [lease.id,lease.token]);
    },
    async deferContinuation(lease: Lease): Promise<boolean> {
      validateLease(lease);
      // Release the job cleanly between already-committed fragments when the
      // invocation time budget is reached so the next cron run resumes safely.
      return update(`UPDATE transcription_private.jobs SET status='PENDING',
        attempts=GREATEST(0,attempts-1),available_at=statement_timestamp(),
        lease_token=NULL,lease_until=NULL,error_code=NULL,updated_at=statement_timestamp()
        WHERE id=$1 AND lease_token=$2 AND status='PROCESSING' AND lease_until>statement_timestamp()`, [lease.id,lease.token]);
    },
    async deferLocalQuota(lease: Lease): Promise<boolean> {
      validateLease(lease);
      // Only call for a proven pre-network denial from the approved manager.
      return update(`UPDATE transcription_private.jobs SET status='WAITING_QUOTA',
        attempts=attempts-1,available_at=statement_timestamp()+interval '5 minutes',
        lease_token=NULL,lease_until=NULL,error_code='local_quota_exhausted',updated_at=statement_timestamp()
        WHERE id=$1 AND lease_token=$2 AND status='PROCESSING' AND attempts>0 AND lease_until>statement_timestamp()`, [lease.id,lease.token]);
    },
    async complete(lease: Lease, transcript: ManagedTranscript): Promise<boolean> {
      validateLease(lease);
      if (!/^[a-z][a-z0-9_-]{0,39}$/.test(transcript.provider) || typeof transcript.text !== 'string' || !Array.isArray(transcript.segments)) {
        throw new TranscriptionError('invalid_job_result');
      }
      const result = JSON.stringify({text:transcript.text,segments:transcript.segments});
      if (Buffer.byteLength(result,'utf8') > 1_900_000) throw new TranscriptionError('job_result_too_large');
      return update(`UPDATE transcription_private.jobs SET status='COMPLETED',provider=$3,result=$4::jsonb,
        lease_token=NULL,lease_until=NULL,error_code=NULL,updated_at=statement_timestamp()
        WHERE id=$1 AND lease_token=$2 AND status='PROCESSING' AND lease_until>statement_timestamp()`, [lease.id,lease.token,transcript.provider,result]);
    },
    async fail(lease: Lease): Promise<boolean> {
      validateLease(lease);
      // No raw provider errors or transcript fragments stored in error_code.
      return update(`UPDATE transcription_private.jobs
        SET status=CASE WHEN status='PROCESSING' THEN 'REVIEW_REQUIRED' ELSE 'FAILED' END,
        error_code=CASE WHEN status='PROCESSING' THEN 'dispatch_outcome_unknown' ELSE 'preparation_failed' END,
        lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
        WHERE id=$1 AND lease_token=$2 AND status IN ('PREPARING','PROCESSING') AND lease_until>statement_timestamp()`, [lease.id,lease.token]);
    },
    async cancel(id: string): Promise<boolean> {
      if (!uuid.test(id)) throw new TranscriptionError('invalid_job_id');
      return update(`UPDATE transcription_private.jobs SET status='CANCELLED',
        lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
        WHERE id=$1 AND status IN ('PENDING','WAITING_QUOTA','PREPARING')`, [id]);
    },
  };
}
