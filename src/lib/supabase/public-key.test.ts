import { describe, expect, it } from 'vitest';
import { resolveSupabasePublicKey } from './public-key';

const syntheticPublishable = ['sb', 'publishable', 'syntheticFixture'].join('_');
const syntheticServerSecret = ['sb', 'secret', 'syntheticFixture'].join('_');
const encodePayload = (role: string) => Buffer.from(JSON.stringify({ role })).toString('base64url');
const legacyServiceJwt = `eyJhbGciOiJIUzI1NiJ9.${encodePayload('service_role')}.synthetic-signature`;

describe('Supabase public key resolution', () => {
  it('accepts the new publishable key name', () => {
    expect(resolveSupabasePublicKey(syntheticPublishable, undefined)).toEqual({
      ok: true, key: syntheticPublishable, source: 'publishable',
    });
  });

  it('keeps legacy anon-key transition support', () => {
    expect(resolveSupabasePublicKey(undefined, 'synthetic-legacy-anon')).toEqual({
      ok: true, key: 'synthetic-legacy-anon', source: 'legacy',
    });
  });

  it('prefers a valid new key when both variables exist', () => {
    expect(resolveSupabasePublicKey(syntheticPublishable, 'legacy-anon')).toMatchObject({
      ok: true, key: syntheticPublishable, source: 'publishable',
    });
  });

  it('does not silently fall back when the new variable is malformed', () => {
    expect(resolveSupabasePublicKey('bad-publishable-value', 'legacy-anon')).toEqual({
      ok: false, reason: 'invalid',
    });
  });

  it('rejects missing public configuration', () => {
    expect(resolveSupabasePublicKey(undefined, '  ')).toEqual({ ok: false, reason: 'missing' });
  });

  it('rejects a server secret in the publishable variable', () => {
    expect(resolveSupabasePublicKey(syntheticServerSecret, 'legacy-anon')).toEqual({
      ok: false, reason: 'invalid',
    });
  });

  it('rejects a legacy privileged JWT in the public anon variable', () => {
    expect(resolveSupabasePublicKey(undefined, legacyServiceJwt)).toEqual({
      ok: false, reason: 'invalid',
    });
  });
});
