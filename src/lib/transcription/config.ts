import 'server-only';
import { createGroqProvider, TranscriptionError, type TranscriptionProvider } from './groq';

type Env = Record<string, string | undefined>;
type Model = 'whisper-large-v3-turbo' | 'whisper-large-v3';
export type TranscriptionConfig = { ready: false; reason: string } | { ready: true; provider: 'groq'; model: Model };

export function transcriptionReadiness(env: Env = process.env): TranscriptionConfig {
  if (env.TRANSCRIPTION_ENABLED !== 'true') return { ready: false, reason: 'disabled' };
  if (env.TRANSCRIPTION_FREE_ONLY !== 'true' || env.GROQ_FREE_TIER_CONFIRMED !== 'true') return { ready: false, reason: 'free_tier_unconfirmed' };
  if (env.GROQ_EXTERNAL_AUDIO_APPROVED !== 'true') return { ready: false, reason: 'external_processing_unapproved' };
  if ((env.TRANSCRIPTION_PROVIDER ?? 'groq') !== 'groq') return { ready: false, reason: 'unsupported_provider' };
  const model = env.GROQ_TRANSCRIPTION_MODEL ?? 'whisper-large-v3-turbo';
  if (model !== 'whisper-large-v3-turbo' && model !== 'whisper-large-v3') return { ready: false, reason: 'unsupported_model' };
  if (!env.GROQ_API_KEY?.trim()) return { ready: false, reason: 'missing_credentials' };
  return { ready: true, provider: 'groq', model };
}

// Must be supplied by a durable atomic quota ledger before wiring this into a worker.
// Charge conservatively before dispatch; ambiguous failures must not release quota automatically.
export interface TranscriptionQuota {
  reserve(input: { provider: string; audioSeconds: number }): Promise<boolean>;
}
export function configuredTranscriptionProvider(quota: TranscriptionQuota, env: Env = process.env, fetcher?: typeof fetch): TranscriptionProvider & { transcribeReserved: (input: Parameters<TranscriptionProvider['transcribe']>[0], audioSeconds: number) => ReturnType<TranscriptionProvider['transcribe']> } {
  const config = transcriptionReadiness(env);
  if (!config.ready) throw new TranscriptionError(config.reason);
  const adapter = createGroqProvider({ apiKey: env.GROQ_API_KEY!.trim(), model: config.model, fetcher });
  return {
    id: adapter.id,
    async transcribe() { throw new TranscriptionError('quota_reservation_required'); },
    async transcribeReserved(input, audioSeconds) {
      // Duration must come from trusted server-side media inspection, never client metadata.
      if (!Number.isFinite(audioSeconds) || audioSeconds <= 0 || audioSeconds > 6480) throw new TranscriptionError('invalid_duration');
      if (!await quota.reserve({ provider: adapter.id, audioSeconds: Math.max(10, Math.ceil(audioSeconds)) })) throw new TranscriptionError('local_quota_exhausted');
      return adapter.transcribe(input);
    },
  };
}
