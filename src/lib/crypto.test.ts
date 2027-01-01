import { afterEach, describe, expect, it, vi } from 'vitest';
import { decrypt, encrypt } from './crypto';

describe('generic AES-GCM encryption', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('round-trips synthetic plaintext with the existing packed base64 format', () => {
    vi.stubEnv('ENCRYPTION_KEY', '1'.repeat(64));
    const ciphertext = encrypt('synthetic-persistent-value');
    expect(Buffer.from(ciphertext, 'base64').length).toBeGreaterThan(28);
    expect(ciphertext).not.toContain('synthetic-persistent-value');
    expect(decrypt(ciphertext)).toBe('synthetic-persistent-value');
  });

  it('rejects a wrong key and tampered authentication data', () => {
    vi.stubEnv('ENCRYPTION_KEY', '1'.repeat(64));
    const ciphertext = encrypt('synthetic-persistent-value');
    vi.stubEnv('ENCRYPTION_KEY', '2'.repeat(64));
    expect(() => decrypt(ciphertext)).toThrow();
    vi.stubEnv('ENCRYPTION_KEY', '1'.repeat(64));
    const packed = Buffer.from(ciphertext, 'base64');
    packed[12] ^= 1;
    expect(() => decrypt(packed.toString('base64'))).toThrow();
  });
});
