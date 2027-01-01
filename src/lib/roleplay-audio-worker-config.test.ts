import { describe, expect, it } from 'vitest';
import { findMissingWorkerEnvVars } from './roleplay-audio-worker-config';

const syntheticSecretKey = ['sb', 'secret', 'synthetic_only_long_value'].join('_');

describe('findMissingWorkerEnvVars', () => {
  it('reports every required variable when the environment is empty', () => {
    expect(findMissingWorkerEnvVars({})).toEqual([
      'DATABASE_URL',
      'NEXT_PUBLIC_SUPABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
    ]);
  });

  it('treats blank values as missing', () => {
    expect(
      findMissingWorkerEnvVars({
        DATABASE_URL: '   ',
        NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: '',
      }),
    ).toEqual(['DATABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
  });

  it('passes when all required variables are configured', () => {
    expect(
      findMissingWorkerEnvVars({
        DATABASE_URL: 'postgresql://user:pass@host:6543/postgres',
        NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
      }),
    ).toEqual([]);
  });

  it('accepts the current Supabase secret-key environment name', () => {
    expect(
      findMissingWorkerEnvVars({
        DATABASE_URL: 'postgresql://user:pass@host:6543/postgres',
        NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
        SUPABASE_SECRET_KEY: syntheticSecretKey,
      }),
    ).toEqual([]);
  });

  it('does not fall back to the legacy key when a new key is malformed', () => {
    expect(findMissingWorkerEnvVars({
      DATABASE_URL: 'postgresql://user:pass@host:6543/postgres',
      NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
      SUPABASE_SECRET_KEY: 'invalid-new-key',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-synthetic-jwt',
    })).toEqual(['SUPABASE_SERVICE_ROLE_KEY']);
  });
});
