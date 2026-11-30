import 'server-only';
import type { PoolClient } from 'pg';
import type { TranscriptionQuota } from './config';
import { TranscriptionError } from './groq';

export type TranscriptionQuotaLimits = { secondsPerHour: number; secondsPerDay: number; requestsPerMinute: number; requestsPerDay: number };
export const GROQ_QUOTA_MAX: Readonly<TranscriptionQuotaLimits> = Object.freeze({
  secondsPerHour: 6480, secondsPerDay: 25920, requestsPerMinute: 18, requestsPerDay: 1800,
});
type QuotaPool = { connect(): Promise<PoolClient> };

// One organization-wide ledger shared across both supported Whisper models.
export function createPostgresTranscriptionQuota(pool: QuotaPool, limits: TranscriptionQuotaLimits = GROQ_QUOTA_MAX): TranscriptionQuota {
  const budget = { ...limits };
  for (const key of Object.keys(GROQ_QUOTA_MAX) as (keyof TranscriptionQuotaLimits)[]) {
    if (!Number.isSafeInteger(budget[key]) || budget[key] < 1 || budget[key] > GROQ_QUOTA_MAX[key]) {
      throw new TranscriptionError('invalid_quota_configuration');
    }
  }
  return {
    async reserve({provider, audioSeconds}) {
      if (provider !== 'groq' || !Number.isSafeInteger(audioSeconds) || audioSeconds < 10 || audioSeconds > 6480) {
        throw new TranscriptionError('invalid_quota_reservation');
      }
      let client: PoolClient | undefined;
      let discard = false;
      try {
        client = await pool.connect();
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        await client.query("SET LOCAL lock_timeout = '5s'");
        await client.query("SET LOCAL statement_timeout = '10s'");
        // Separate statement: READ COMMITTED takes a fresh snapshot AFTER
        // the lock is acquired. All replicas must use this same lock key.
        await client.query('SELECT pg_advisory_xact_lock(194, 20261130)');
        const result = await client.query<{ reserved: number }>(
          `WITH usage AS (
             SELECT COALESCE(SUM(audio_seconds) FILTER (WHERE reserved_at > statement_timestamp() - interval '1 hour'), 0) AS hour_seconds,
                    COALESCE(SUM(audio_seconds), 0) AS day_seconds,
                    COUNT(*) FILTER (WHERE reserved_at > statement_timestamp() - interval '1 minute') AS minute_requests,
                    COUNT(*) AS day_requests
             FROM transcription_private.quota_reservations
             WHERE provider = $1 AND reserved_at > statement_timestamp() - interval '24 hours'
           )
           INSERT INTO transcription_private.quota_reservations(provider, audio_seconds)
           SELECT $1, $2::integer FROM usage
           WHERE hour_seconds + $2::integer <= $3::integer
             AND day_seconds + $2::integer <= $4::integer
             AND minute_requests + 1 <= $5::integer
             AND day_requests + 1 <= $6::integer
           RETURNING 1 AS reserved`,
          [provider, audioSeconds, budget.secondsPerHour, budget.secondsPerDay, budget.requestsPerMinute, budget.requestsPerDay],
        );
        await client.query('COMMIT');
        return result.rows.length === 1;
      } catch {
        if (client) {
          try { await client.query('ROLLBACK'); } catch { discard = true; }
        }
        // Unknown COMMIT outcome may consume budget, but must never send audio.
        throw new TranscriptionError('quota_ledger_unavailable');
      } finally {
        client?.release(discard);
      }
    },
  };
}
