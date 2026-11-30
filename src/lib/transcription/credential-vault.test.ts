// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/prisma',()=>({default:{$queryRaw:vi.fn(),$executeRaw:vi.fn()}}));
import prisma from '@/lib/prisma';
import { inspectGroqVault, stageGroqCredential } from './credential-vault';
import { openGroqCredential } from './credential-crypto';
const env={TRANSCRIPTION_VAULT_ENABLED:'true',TRANSCRIPTION_VAULT_ENCRYPTION_KEY:'a'.repeat(64)};
const secret='gsk_fixture_secret_123456';
describe('staged Groq vault',()=>{
  beforeEach(()=>vi.resetAllMocks());
  it('does not access the database when disabled or when processing is enabled',async()=>{
    expect(await inspectGroqVault({})).toBe('disabled');
    expect(await stageGroqCredential(secret,{...env,TRANSCRIPTION_ENABLED:'true'})).toBe('blocked');
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
  it('writes only ciphertext and refuses replacement of existing rows',async()=>{
    vi.mocked(prisma.$executeRaw).mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    expect(await stageGroqCredential(secret,env)).toBe('saved');
    const call=vi.mocked(prisma.$executeRaw).mock.calls[0];
    const revision=String(call[1]),sealed=String(call[2]);
    expect(JSON.stringify(call)).not.toContain(secret);
    expect(openGroqCredential(sealed,revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY)).toBe(secret);
    expect(String(call[0])).toContain('ON CONFLICT(provider) DO NOTHING');
    expect(await stageGroqCredential(secret,env)).toBe('already_staged');
  });
  it('reports recovery required without disclosing a damaged row',async()=>{
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{revision:'11111111-1111-4111-8111-111111111111',sealed_key:'damaged'}]);
    expect(await inspectGroqVault(env)).toBe('recovery_required');
  });
  it('does not expose database error details',async()=>{
    vi.mocked(prisma.$executeRaw).mockRejectedValue(new Error(secret));
    expect(await stageGroqCredential(secret,env)).toBe('unavailable');
  });
});
