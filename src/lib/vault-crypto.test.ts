import { afterEach, describe, expect, it, vi } from 'vitest';
import { decryptPassword, encryptPassword } from './vault-crypto';

describe('VaultAccount credential encryption', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('round-trips synthetic credentials without changing the stored format', () => {
    vi.stubEnv('APP_SECRET', 'synthetic-vault-master-one');
    vi.stubEnv('NEXTAUTH_SECRET', 'synthetic-auth-secret-separate');
    const ciphertext = encryptPassword('synthetic-provider-password');
    expect(ciphertext).toMatch(/^[a-f0-9]{32}:[a-f0-9]{32}:[a-f0-9]+$/);
    expect(ciphertext).not.toContain('synthetic-provider-password');
    expect(decryptPassword(ciphertext)).toBe('synthetic-provider-password');
  });

  it('rejects a wrong master key through GCM authentication', () => {
    vi.stubEnv('APP_SECRET', 'synthetic-vault-master-one');
    const ciphertext = encryptPassword('synthetic-provider-password');
    vi.stubEnv('APP_SECRET', 'synthetic-vault-master-two');
    expect(() => decryptPassword(ciphertext)).toThrow();
  });

  it('retains NEXTAUTH_SECRET as the documented legacy fallback when APP_SECRET is absent', () => {
    vi.stubEnv('APP_SECRET', '');
    vi.stubEnv('NEXTAUTH_SECRET', 'synthetic-legacy-vault-master');
    const ciphertext = encryptPassword('synthetic-legacy-credential');
    expect(decryptPassword(ciphertext)).toBe('synthetic-legacy-credential');
  });
});
