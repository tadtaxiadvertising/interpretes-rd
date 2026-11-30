// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/prisma',()=>({default:{$queryRaw:vi.fn(),$executeRaw:vi.fn()}}));
import prisma from '@/lib/prisma';
import { sealGroqCredential } from './credential-crypto';
import { selectVaultCredential, resolveGroqRuntimeEnv, inspectVaultSelection } from './credential-selection';
const env={TRANSCRIPTION_VAULT_ENABLED:'true',TRANSCRIPTION_VAULT_PROBE_ENABLED:'true',TRANSCRIPTION_FREE_ONLY:'true',GROQ_FREE_TIER_CONFIRMED:'true',TRANSCRIPTION_VAULT_ENCRYPTION_KEY:'a'.repeat(64),GROQ_API_KEY:'environment-fixture'};
const secret='gsk_vault_fixture_123456';
const revision='11111111-1111-4111-8111-111111111111';
const sealed_key=sealGroqCredential(secret,revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY);
function response(id:string){return new Response(JSON.stringify({object:'list',data:[{id,active:true}]}));}
describe('Groq credential selection',()=>{
  beforeEach(()=>vi.resetAllMocks());
  it('preserves default environment source without DB access',async()=>{
    expect(await resolveGroqRuntimeEnv(env)).toBe(env);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
  it('blocks selection while inference is enabled',async()=>{
    const fetcher=vi.fn<typeof fetch>();
    expect(await selectVaultCredential({...env,TRANSCRIPTION_ENABLED:'true'},fetcher)).toBe('blocked');
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('requires the configured audio model in a fresh provider response',async()=>{
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{revision,sealed_key}]);
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(response('openai/gpt-oss-20b'));
    expect(await selectVaultCredential(env,fetcher)).toBe('verification_failed');
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
  it('stores selection only for the verified revision and never writes plaintext',async()=>{
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{revision,sealed_key}]);
    vi.mocked(prisma.$executeRaw).mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const fetcher=vi.fn<typeof fetch>().mockImplementation(async()=>response('whisper-large-v3-turbo'));
    expect(await selectVaultCredential(env,fetcher)).toBe('selected');
    expect(await selectVaultCredential(env,fetcher)).toBe('conflict');
    const call=vi.mocked(prisma.$executeRaw).mock.calls[0];
    expect(call).toContain(revision);
    expect(call).toContain('whisper-large-v3-turbo');
    expect(JSON.stringify(call)).not.toContain(secret);
    expect(String(call[0])).toContain('AND sealed_key=');
  });
  it('uses selected vault secret exclusively and does not mutate environment',async()=>{
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{revision,sealed_key}]);
    const source={...env,TRANSCRIPTION_CREDENTIAL_SOURCE:'vault'};
    expect((await resolveGroqRuntimeEnv(source)).GROQ_API_KEY).toBe(secret);
    expect(source.GROQ_API_KEY).toBe('environment-fixture');
    expect(String(vi.mocked(prisma.$queryRaw).mock.calls[0][0])).toContain('s.credential_revision=c.revision');
    expect(await inspectVaultSelection(source)).toBe('selected');
  });
  it('never falls back to the environment key when selection is missing or database fails',async()=>{
    const source={...env,TRANSCRIPTION_CREDENTIAL_SOURCE:'vault'};
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error(secret));
    await expect(resolveGroqRuntimeEnv(source)).rejects.toMatchObject({code:'vault_selection_required'});
    await expect(resolveGroqRuntimeEnv(source)).rejects.toMatchObject({code:'vault_selection_unavailable'});
  });
  it('rejects an invalid source and missing encryption key',async()=>{
    await expect(resolveGroqRuntimeEnv({...env,TRANSCRIPTION_CREDENTIAL_SOURCE:'unknown'})).rejects.toMatchObject({code:'vault_selection_blocked'});
    await expect(resolveGroqRuntimeEnv({...env,TRANSCRIPTION_CREDENTIAL_SOURCE:'vault',TRANSCRIPTION_VAULT_ENCRYPTION_KEY:''})).rejects.toMatchObject({code:'vault_selection_blocked'});
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});
