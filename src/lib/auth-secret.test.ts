import { describe, expect, it } from 'vitest';
import { resolveAuthSecret } from './auth-secret';

describe('Auth.js secret configuration', () => {
  it('uses an explicit authentication secret', () => {
    expect(resolveAuthSecret({ NODE_ENV: 'production', AUTH_SECRET: 'auth-synthetic' })).toBe('auth-synthetic');
  });

  it('preserves the legacy derived value during the compatibility phase', () => {
    expect(resolveAuthSecret({ NODE_ENV: 'production', ENCRYPTION_KEY: 'encryption-synthetic' })).toBe(
      '0024b210b1bbb2c6897affb449de9671',
    );
  });

  it('prefers explicit AUTH_SECRET over the transitional encryption fallback', () => {
    expect(resolveAuthSecret({ NODE_ENV: 'production', AUTH_SECRET: 'auth-synthetic', ENCRYPTION_KEY: 'encryption-synthetic' })).toBe('auth-synthetic');
  });

  it('fails closed in production when the authentication secret is absent', () => {
    expect(resolveAuthSecret({ NODE_ENV: 'production' })).toBeUndefined();
  });

  it('creates a development-only secret when absent', () => {
    const first = resolveAuthSecret({ NODE_ENV: 'test' });
    const second = resolveAuthSecret({ NODE_ENV: 'test' });
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(second).not.toBe(first);
  });
});
