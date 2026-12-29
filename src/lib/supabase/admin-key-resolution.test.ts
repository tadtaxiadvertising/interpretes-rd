// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getSupabaseServiceRoleKey } from './admin';
import { resolveSupabaseServerKey } from './server-key';

const syntheticSecretKey = ['sb', 'secret', 'x'.repeat(28)].join('_');

describe('Supabase server key resolution', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('reports missing configuration without exposing a key value', () => {
    expect(resolveSupabaseServerKey({})).toEqual({ ok: false, reason: 'missing' });
  });

  it('supports a secret key alone', () => {
    expect(resolveSupabaseServerKey({ SUPABASE_SECRET_KEY: syntheticSecretKey })).toEqual({
      ok: true, key: syntheticSecretKey, source: 'secret',
    });
  });

  it('supports a legacy key alone during transition', () => {
    expect(resolveSupabaseServerKey({ SUPABASE_SERVICE_ROLE_KEY: 'legacy-synthetic-jwt' })).toEqual({
      ok: true, key: 'legacy-synthetic-jwt', source: 'legacy',
    });
  });

  it('prefers the new key when both names are configured', () => {
    expect(resolveSupabaseServerKey({ SUPABASE_SECRET_KEY: syntheticSecretKey, SUPABASE_SERVICE_ROLE_KEY: 'legacy-synthetic-jwt' })).toMatchObject({
      ok: true, source: 'secret',
    });
  });

  it('prepares phase B by rejecting legacy names while retaining the new key', () => {
    expect(resolveSupabaseServerKey({ SUPABASE_SERVICE_ROLE_KEY: 'legacy-synthetic-jwt' }, false))
      .toEqual({ ok: false, reason: 'missing' });
    expect(resolveSupabaseServerKey({ SUPABASE_SECRET_KEY: syntheticSecretKey }, false))
      .toMatchObject({ ok: true, source: 'secret' });
  });

  it('prefers the current secret-key environment variable during migration', () => {
    vi.stubEnv('SUPABASE_SECRET_KEY', syntheticSecretKey);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'legacy-synthetic-jwt');
    vi.stubEnv('SUPABASE_SERVICE_KEY', 'compat-synthetic');
    expect(getSupabaseServiceRoleKey()).toBe(syntheticSecretKey);
  });

  it('retains compatibility with the legacy service-role variable', () => {
    vi.stubEnv('SUPABASE_SECRET_KEY', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'legacy-synthetic-jwt');
    vi.stubEnv('SUPABASE_SERVICE_KEY', '');
    expect(getSupabaseServiceRoleKey()).toBe('legacy-synthetic-jwt');
  });

  it('retains compatibility with the historical service-key alias', () => {
    vi.stubEnv('SUPABASE_SECRET_KEY', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    vi.stubEnv('SUPABASE_SERVICE_KEY', 'compat-synthetic');
    expect(getSupabaseServiceRoleKey()).toBe('compat-synthetic');
  });

  it('rejects a malformed new key without falling back to a legacy key', () => {
    vi.stubEnv('SUPABASE_SECRET_KEY', 'bad-new-key');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'legacy-synthetic-jwt');
    expect(() => getSupabaseServiceRoleKey()).toThrow('invalid format');
  });
});
