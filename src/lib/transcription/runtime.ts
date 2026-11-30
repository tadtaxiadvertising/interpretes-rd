import 'server-only';
import { getRawPool } from '@/lib/prisma';
import { configuredTranscriptionProvider, transcriptionReadiness } from './config';
import { createPostgresTranscriptionQuota, type TranscriptionQuotaLimits } from './postgres-quota';
import { TranscriptionError } from './groq';
import { createTranscriptionManager } from './manager';
import { resolveGroqRuntimeEnv } from './credential-selection';
import { createGroqTextReviewer } from './groq-text';
import { createPostgresTextQuota, readTextQuotaLimits } from './text-quota';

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

// Server-side composition for the explicitly enabled Studio pilot.
export async function getRuntimeTranscriptionProvider(env: Record<string,string | undefined> = process.env) {
  if (env.TRANSCRIPTION_ENABLED !== 'true') throw new TranscriptionError('disabled');
  env = await resolveGroqRuntimeEnv(env);
  const readiness = transcriptionReadiness(env);
  if (!readiness.ready) throw new TranscriptionError(readiness.reason);
  const limits = readGroqQuotaLimits(env);
  return configuredTranscriptionProvider(createPostgresTranscriptionQuota(getRawPool(), limits), env);
}

// Only Groq is registered today. Additional providers require their own quota
// adapter, explicit privacy approval and confirmed billing configuration.
export async function getRuntimeTranscriptionManager(env: Record<string,string | undefined> = process.env) {
  const adapter = await getRuntimeTranscriptionProvider(env);
  const priority = (env.TRANSCRIPTION_PROVIDER_PRIORITY ?? 'groq').split(',').map(id => id.trim());
  return createTranscriptionManager([{
    adapter,
    freeTierConfirmed: env.GROQ_FREE_TIER_CONFIRMED === 'true',
    externalAudioApproved: env.GROQ_EXTERNAL_AUDIO_APPROVED === 'true',
  }], priority);
}

// Text review stays opt-in: the review route constructs this reviewer only
// after the text flags pass. Vault selection is still unverified for text, so
// only environment credentials are accepted here.
export function getRuntimeTextReviewer(env:Record<string,string|undefined>=process.env){
  if(env.TRANSCRIPTION_ENABLED!=='true'||env.TRANSCRIPTION_TEXT_ENABLED!=='true')throw new TranscriptionError('text_review_disabled');
  if((env.TRANSCRIPTION_CREDENTIAL_SOURCE??'environment')!=='environment')throw new TranscriptionError('text_vault_selection_unverified');
  return createGroqTextReviewer(createPostgresTextQuota(getRawPool(),readTextQuotaLimits(env)),env);
}
