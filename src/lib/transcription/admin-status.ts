import 'server-only';
import { transcriptionReadiness } from './config';
import { GROQ_QUOTA_MAX, type TranscriptionQuotaLimits } from './postgres-quota';

type Env = Record<string,string | undefined>;
const quotaFields = {
  secondsPerHour:'GROQ_AUDIO_SECONDS_PER_HOUR',
  secondsPerDay:'GROQ_AUDIO_SECONDS_PER_DAY',
  requestsPerMinute:'GROQ_AUDIO_REQUESTS_PER_MINUTE',
  requestsPerDay:'GROQ_AUDIO_REQUESTS_PER_DAY',
} as const;

export function getTranscriptionAdminStatus(env: Env = process.env) {
  const readiness = transcriptionReadiness(env);
  const limits = {} as Record<keyof TranscriptionQuotaLimits, number | null>;
  for (const key of Object.keys(quotaFields) as (keyof TranscriptionQuotaLimits)[]) {
    const raw = env[quotaFields[key]];
    const number = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
    limits[key] = Number.isSafeInteger(number) && number >= 1 && number <= GROQ_QUOTA_MAX[key] ? number : null;
  }
  const priorityValid = (env.TRANSCRIPTION_PROVIDER_PRIORITY ?? 'groq').trim() === 'groq';
  const quotasConfigured = Object.values(limits).every(value => value !== null);
  const originConfigured = (() => {
    try { const url = new URL(env.FRONTEND_ORIGIN ?? ''); return ['https:','http:'].includes(url.protocol) && url.origin === env.FRONTEND_ORIGIN; }
    catch { return false; }
  })();
  const audioModel = env.GROQ_TRANSCRIPTION_MODEL ?? 'whisper-large-v3-turbo';
  const textModel = env.GROQ_TEXT_MODEL ?? 'openai/gpt-oss-20b';
  const rawSource = env.TRANSCRIPTION_CREDENTIAL_SOURCE ?? 'environment';
  const credentialSource = rawSource === 'vault' || rawSource === 'environment' ? rawSource : ('invalid' as const);
  return {
    provider:'groq' as const,
    credentialPresent:Boolean(env.GROQ_API_KEY?.trim()),
    credentialSource,
    enabled:env.TRANSCRIPTION_ENABLED === 'true',
    freeTierConfirmed:env.TRANSCRIPTION_FREE_ONLY === 'true' && env.GROQ_FREE_TIER_CONFIRMED === 'true',
    audioApproved:env.GROQ_EXTERNAL_AUDIO_APPROVED === 'true',
    textApproved:env.GROQ_EXTERNAL_TEXT_APPROVED === 'true',
    pilotEnabled:env.TRANSCRIPTION_STUDIO_PILOT_ENABLED === 'true',
    workerEnabled:env.TRANSCRIPTION_WORKER_ENABLED === 'true',
    textEnabled:env.TRANSCRIPTION_TEXT_ENABLED === 'true',
    usageMonitorEnabled:env.TRANSCRIPTION_USAGE_MONITOR_ENABLED === 'true',
    privateFlowEnabled:
      env.TRANSCRIPTION_ENABLED === 'true' &&
      env.TRANSCRIPTION_PRIVATE_SOURCE_ENABLED === 'true' &&
      env.TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED === 'true' &&
      env.TRANSCRIPTION_STORAGE_APPROVED === 'true' &&
      env.TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED === 'true' &&
      env.TRANSCRIPTION_STORAGE_MAINTENANCE !== 'true',
    audioModel:audioModel === 'whisper-large-v3-turbo' || audioModel === 'whisper-large-v3' ? audioModel : null,
    textModel:textModel === 'openai/gpt-oss-20b' || textModel === 'openai/gpt-oss-120b' ? textModel : null,
    priorityValid, originConfigured, quotasConfigured, limits,
    configurationReady:readiness.ready && priorityValid && quotasConfigured && originConfigured,
    // No external API call or DB check. Configuration alone cannot prove readiness.
  };
}
export type TranscriptionAdminStatus = ReturnType<typeof getTranscriptionAdminStatus>;
