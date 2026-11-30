// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  authorizeTranscriptionWorkerCron,
  validTranscriptionWorkerCronSecret,
} from './cron-auth';

const secret = 'a1'.repeat(32);

describe('transcription worker scheduler credential', () => {
  it('accepts only a 64-hex secret and the exact bearer header', () => {
    expect(validTranscriptionWorkerCronSecret(secret)).toBe(true);
    expect(authorizeTranscriptionWorkerCron(`Bearer ${secret}`, secret)).toBe(true);
  });

  it('fails closed when the secret is missing, empty or weak', () => {
    expect(validTranscriptionWorkerCronSecret(undefined)).toBe(false);
    expect(validTranscriptionWorkerCronSecret('')).toBe(false);
    expect(validTranscriptionWorkerCronSecret('a'.repeat(63))).toBe(false);
    expect(validTranscriptionWorkerCronSecret(`${'a'.repeat(63)}z`)).toBe(false);
    expect(authorizeTranscriptionWorkerCron(`Bearer ${secret}`, undefined)).toBe(false);
    expect(authorizeTranscriptionWorkerCron(`Bearer ${secret}`, '')).toBe(false);
    expect(authorizeTranscriptionWorkerCron(`Bearer ${secret}`, 'a'.repeat(63))).toBe(false);
  });

  it('rejects malformed, differently cased or mismatched headers', () => {
    expect(authorizeTranscriptionWorkerCron(null, secret)).toBe(false);
    expect(authorizeTranscriptionWorkerCron('', secret)).toBe(false);
    expect(authorizeTranscriptionWorkerCron(secret, secret)).toBe(false);
    expect(authorizeTranscriptionWorkerCron(`bearer ${secret}`, secret)).toBe(false);
    expect(authorizeTranscriptionWorkerCron(`Bearer ${secret} `, secret)).toBe(false);
    expect(authorizeTranscriptionWorkerCron(`Bearer ${'a'.repeat(64)}`, secret)).toBe(false);
    expect(authorizeTranscriptionWorkerCron(`Bearer ${secret.slice(0, 63)}`, secret)).toBe(false);
  });
});
