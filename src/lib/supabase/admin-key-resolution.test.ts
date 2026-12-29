// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getSupabaseServiceRoleKey } from './admin';

describe('Supabase server key resolution', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('prefers the current secret-key environment variable during migration', () => {
    vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_synthetic_current');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'legacy-synthetic-jwt');
    vi.stubEnv('SUPABASE_SERVICE_KEY', 'compat-synthetic');
    expect(getSupabaseServiceRoleKey()).toBe('sb_secret_synthetic_current');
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
});
