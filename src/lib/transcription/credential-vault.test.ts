// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/prisma',()=>({default:{$queryRaw:vi.fn(),$executeRaw:vi.fn()}}));
import prisma from '@/lib/prisma';
import { inspectGroqVault, stageGroqCredential, probeStagedGroqCredential } from './credential-vault';
import { openGroqCredential, sealGroqCredential } from './credential-crypto';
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

describe('staged Groq metadata test',()=>{
  const enabled={...env,TRANSCRIPTION_VAULT_PROBE_ENABLED:'true',TRANSCRIPTION_FREE_ONLY:'true',GROQ_FREE_TIER_CONFIRMED:'true'};
  beforeEach(()=>vi.resetAllMocks());
  it('blocks before reading secrets when not enabled or processing is active',async()=>{
    const fetcher=vi.fn<typeof fetch>();
    expect(await probeStagedGroqCredential(env,fetcher)).toEqual({status:'blocked'});
    expect(await probeStagedGroqCredential({...enabled,TRANSCRIPTION_ENABLED:'true'},fetcher)).toEqual({status:'blocked'});
    expect(await probeStagedGroqCredential({...enabled,GROQ_FREE_TIER_CONFIRMED:'false'},fetcher)).toEqual({status:'blocked'});
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('tests only the staged credential without updating database state',async()=>{
    const revision='11111111-1111-4111-8111-111111111111';
    const sealed_key=sealGroqCredential(secret,revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{revision,sealed_key}]);
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({object:'list',data:[{id:'whisper-large-v3-turbo'}]})));
    expect(await probeStagedGroqCredential(enabled,fetcher)).toEqual({status:'accepted',models:['whisper-large-v3-turbo']});
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({Authorization:'Bearer '+secret});
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});
