// Server-side provider adapter. No automatic paid fallback.
import { refineGroqTurns } from './turn-segmentation';
export type Transcript = { text: string; segments: { start: number; end: number; text: string }[] };
export type TranscriptionInput = { audio: Blob; filename: string; language?: string; signal?: AbortSignal; preciseTurns?: boolean };
export interface TranscriptionProvider {
  id: string;
  transcribe(input: TranscriptionInput): Promise<Transcript>;
}
export class TranscriptionError extends Error {
  constructor(public readonly code: string, public readonly status?: number) { super(code); }
}
export function createGroqProvider(options: { apiKey: string; model?: 'whisper-large-v3-turbo' | 'whisper-large-v3'; fetcher?: typeof fetch }): TranscriptionProvider {
  const fetcher = options.fetcher ?? fetch;
  return {
    id: 'groq',
    async transcribe({ audio, filename, language, signal, preciseTurns }) {
      if (typeof window !== 'undefined') throw new TranscriptionError('server_only');
      if (!options.apiKey.trim()) throw new TranscriptionError('missing_credentials');
      if (!audio.size || audio.size > 25_000_000) throw new TranscriptionError('invalid_file_size');
      if (!/\.(flac|mp3|mp4|mpeg|mpga|m4a|ogg|wav|webm)$/i.test(filename)) throw new TranscriptionError('unsupported_format');
      if (language && !/^[a-z]{2}$/.test(language)) throw new TranscriptionError('invalid_language');
      if (signal?.aborted) throw new TranscriptionError('request_aborted');
      const form = new FormData();
      form.append('file', audio, filename);
      form.append('model', options.model ?? 'whisper-large-v3-turbo');
      form.append('response_format', 'verbose_json');
      form.append('temperature', '0');
      if (preciseTurns) {
        form.append('timestamp_granularities[]', 'segment');
        form.append('timestamp_granularities[]', 'word');
      }
      if (language) form.append('language', language);
      const timeout = AbortSignal.timeout(90_000);
      const requestSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
      const response = await fetcher('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST', headers: { Authorization: 'Bearer ' + options.apiKey },
        body: form, signal: requestSignal, redirect: 'error', cache: 'no-store',
      });
      if (!response.ok) throw new TranscriptionError(response.status === 429 ? 'quota_exhausted' : 'provider_error', response.status);
      const data = await response.json();
      if (typeof data?.text !== 'string') throw new TranscriptionError('invalid_response');
      const segments: Transcript['segments'] = [];
      if (Array.isArray(data.segments)) {
        for (const s of data.segments as Record<string, unknown>[]) {
          if (typeof s?.text !== 'string' || typeof s.start !== 'number' || typeof s.end !== 'number' || !Number.isFinite(s.start) || !Number.isFinite(s.end) || s.start < 0 || s.end < s.start) {
            throw new TranscriptionError('invalid_response');
          }
          // Skip whitespace-only or sub-millisecond zero-duration artifacts emitted by Whisper.
          if (!s.text.trim() || Math.round(s.end * 1000) <= Math.round(s.start * 1000)) continue;
          segments.push({ start: s.start, end: s.end, text: s.text });
        }
      }
      return { text: data.text, segments: preciseTurns ? refineGroqTurns(segments, data.words) : segments };
    },
  };
}
