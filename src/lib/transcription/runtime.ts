import 'server-only';
import { getRawPool } from '@/lib/prisma';
import { configuredTranscriptionProvider, transcriptionReadiness } from './config';
import { createPostgresTranscriptionQuota, type TranscriptionQuotaLimits } from './postgres-quota';
import { TranscriptionError } from './groq';

export function readGroqQuotaLimits(env: Record<string, string | undefined>): TranscriptionQuotaLimits {
  function parse(name: string): number {
    const value = env[name];
    if (!value || !/^\d+$/.test(value)) throw new TranscriptionError('quota_limits_unconfirmed');
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1) throw new TranscriptionError('invalid_quota_configuration');
    return parsed;
  }
  return {
    secondsPerHour: parse('GROQ_AUDIO_SECONDS_PER_HOUR'),
    secondsPerDay: parse('GROQ_AUDIO_SECONDS_PER_DAY'),
    requestsPerMinute: parse('GROQ_AUDIO_REQUESTS_PER_MINUTE'),
    requestsPerDay: parse('GROQ_AUDIO_REQUESTS_PER_DAY'),
  };
}

// Server-side composition only. No route, scheduler or worker invokes it yet.
export function getRuntimeTranscriptionProvider(env = process.env) {
  const readiness = transcriptionReadiness(env);
  if (!readiness.ready) throw new TranscriptionError(readiness.reason);
  const limits = readGroqQuotaLimits(env);
  return configuredTranscriptionProvider(createPostgresTranscriptionQuota(getRawPool(), limits), env);
}
