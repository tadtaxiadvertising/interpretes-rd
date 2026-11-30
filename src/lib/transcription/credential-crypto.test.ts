// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { openGroqCredential, sealGroqCredential, validGroqCredential, validVaultMasterKey } from './credential-crypto';
const key='a'.repeat(64);
const secret='gsk_fixture_secret_123456';
const revision='11111111-1111-4111-8111-111111111111';
describe('Groq credential encryption',()=>{
  it('encrypts with a unique nonce and decrypts only with the original key',()=>{
    const sealed=sealGroqCredential(secret,revision,key);
    expect(sealed).not.toContain(secret);
    expect(sealGroqCredential(secret,revision,key)).not.toBe(sealed);
    expect(openGroqCredential(sealed,revision,key)).toBe(secret);
    expect(openGroqCredential(sealed,revision,'b'.repeat(64))).toBeNull();
  });
  it('binds ciphertext to the credential revision and rejects tampering',()=>{
    const sealed=sealGroqCredential(secret,revision,key);
    expect(openGroqCredential(sealed,'22222222-2222-4222-8222-222222222222',key)).toBeNull();
    const last=sealed.slice(-1);
    expect(openGroqCredential(sealed.slice(0,-1)+(last==='a'?'b':'a'),revision,key)).toBeNull();
    expect(openGroqCredential('broken',revision,key)).toBeNull();
  });
  it('rejects malformed secrets and encryption keys',()=>{
    expect(validGroqCredential('invalid\nsecret')).toBe(false);
    expect(validVaultMasterKey('missing')).toBe(false);
    expect(()=>sealGroqCredential(secret,revision,undefined)).toThrow('invalid_vault_input');
  });
});
