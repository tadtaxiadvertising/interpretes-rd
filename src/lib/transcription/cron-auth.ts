import { timingSafeEqual } from 'node:crypto';

const SECRET_PATTERN = /^[a-fA-F0-9]{64}$/;
const HEADER_PATTERN = /^Bearer ([a-fA-F0-9]{64})$/;

/**
 * Dedicated scheduler credential for the private transcription worker. It is
 * deliberately separate from the general `CRON_SECRET` so a scheduler that
 * triggers transcription cannot reach any other operational route.
 */
export function validTranscriptionWorkerCronSecret(value: string | undefined): value is string {
  return typeof value === 'string' && SECRET_PATTERN.test(value);
}

/**
 * Fail-closed verification of the transcription scheduler caller. Returns true
 * only when a 64-hex secret is configured AND the request presents the exact
 * `Authorization: Bearer <secret>` header. A missing or weak secret rejects
 * every request; there is no fallback to a browser session or shared key.
 */
export function authorizeTranscriptionWorkerCron(
  header: string | null | undefined,
  secret: string | undefined,
): boolean {
  if (!validTranscriptionWorkerCronSecret(secret) || !header) return false;
  const match = HEADER_PATTERN.exec(header);
  if (!match) return false;
  return timingSafeEqual(Buffer.from(match[1], 'hex'), Buffer.from(secret, 'hex'));
}
