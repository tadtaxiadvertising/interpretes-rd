import 'server-only';
import { TranscriptionError, type TranscriptionInput, type Transcript } from './groq';

export interface ReservedTranscriptionProvider {
  readonly id: string;
  transcribeReserved(input: TranscriptionInput, audioSeconds: number): Promise<Transcript>;
}
export interface ApprovedTranscriptionProvider {
  readonly adapter: ReservedTranscriptionProvider;
  readonly freeTierConfirmed: boolean;
  readonly externalAudioApproved: boolean;
}
export type ManagedTranscript = Transcript & { provider: string };

// Only explicitly approved providers are eligible. Fallback is allowed ONLY
// after a trusted adapter denies its local reservation before any network call.
// Ambiguous failures (429 included) never resend audio automatically.
export function createTranscriptionManager(
  providers: readonly ApprovedTranscriptionProvider[],
  priority: readonly string[],
) {
  const registry = new Map<string, ReservedTranscriptionProvider>();
  const known = new Set<string>();
  for (const entry of providers) {
    const id = entry.adapter.id;
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(id) || known.has(id)) {
      throw new TranscriptionError('invalid_provider_registry');
    }
    known.add(id);
    if (entry.freeTierConfirmed === true && entry.externalAudioApproved === true) {
      registry.set(id, entry.adapter);
    }
  }
  if (!priority.length || new Set(priority).size !== priority.length ||
      priority.some(id => !registry.has(id))) {
    throw new TranscriptionError('invalid_provider_priority');
  }
  const ordered = priority.map(id => ({id, adapter: registry.get(id)!}));
  return {
    providerIds: () => ordered.map(({id}) => id),
    async transcribe(input: TranscriptionInput, audioSeconds: number): Promise<ManagedTranscript> {
      if (!Number.isFinite(audioSeconds) || audioSeconds <= 0) {
        throw new TranscriptionError('invalid_duration');
      }
      for (const {id, adapter} of ordered) {
        try {
          const transcript = await adapter.transcribeReserved(input, audioSeconds);
          return { ...transcript, provider: id };
        } catch (error) {
          if (error instanceof TranscriptionError && error.code === 'local_quota_exhausted') continue;
          if (error instanceof TranscriptionError) throw error;
          throw new TranscriptionError('provider_failure');
        }
      }
      throw new TranscriptionError('all_local_quotas_exhausted');
    },
  };
}
