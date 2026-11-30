// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/prisma',()=>({default:{$queryRaw:vi.fn(),$transaction:vi.fn()}}));
import prisma from '@/lib/prisma';
import { sealGroqCredential,openGroqCredential } from './credential-crypto';
import { rotateGroqCredential } from './credential-rotation';
const env={TRANSCRIPTION_VAULT_ENABLED:'true',TRANSCRIPTION_VAULT_PROBE_ENABLED:'true',TRANSCRIPTION_VAULT_ROTATION_ENABLED:'true',TRANSCRIPTION_FREE_ONLY:'true',GROQ_FREE_TIER_CONFIRMED:'true',TRANSCRIPTION_VAULT_ENCRYPTION_KEY:'a'.repeat(64)};
const revision='11111111-1111-4111-8111-111111111111';
const old='gsk_old_fixture_123456',replacement='gsk_new_fixture_123456';
const sealed_key=sealGroqCredential(old,revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY);
const execute=vi.fn();
function validProbe(){return new Response(JSON.stringify({object:'list',data:[{id:'whisper-large-v3-turbo',active:true}]}));}
describe('Groq credential rotation',()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{revision,sealed_key}]);
    vi.mocked(prisma.$transaction).mockImplementation((async (callback: (tx:unknown)=>Promise<unknown>)=>callback({$executeRaw:execute})) as never);
  });
  it('blocks active processing and stale revision before sending a key',async()=>{
    const fetcher=vi.fn<typeof fetch>();
    expect(await rotateGroqCredential(replacement,revision,{...env,TRANSCRIPTION_ENABLED:'true'},fetcher)).toBe('blocked');
    expect(await rotateGroqCredential(replacement,'22222222-2222-4222-8222-222222222222',env,fetcher)).toBe('conflict');
    expect(fetcher).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('preserves the existing key if new credential is rejected',async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(new Response('',{status:401}));
    expect(await rotateGroqCredential(replacement,revision,env,fetcher)).toBe('verification_failed');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('writes ciphertext and invalidates selection in one transaction without modifying quotas',async()=>{
    execute.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    expect(await rotateGroqCredential(replacement,revision,env,vi.fn<typeof fetch>().mockResolvedValue(validProbe()))).toBe('rotated');
    expect(execute).toHaveBeenCalledTimes(2);
    const [sql,newRevision,ciphertext,expected]=execute.mock.calls[0];
    expect(String(sql)).toContain('AND sealed_key=');
    expect(expected).toBe(revision);
    expect(openGroqCredential(ciphertext,newRevision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY)).toBe(replacement);
    expect(JSON.stringify(execute.mock.calls)).not.toContain(replacement);
    expect(String(execute.mock.calls[1][0])).toContain('DELETE FROM transcription_private.provider_selection');
  });
  it('does not clear selection if another administrator won the race',async()=>{
    execute.mockResolvedValueOnce(0);
    expect(await rotateGroqCredential(replacement,revision,env,vi.fn<typeof fetch>().mockResolvedValue(validProbe()))).toBe('conflict');
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it('protects the only recoverable ciphertext when the original key is unavailable',async()=>{
    const fetcher=vi.fn<typeof fetch>();
    expect(await rotateGroqCredential(replacement,revision,{...env,TRANSCRIPTION_VAULT_ENCRYPTION_KEY:'b'.repeat(64)},fetcher)).toBe('blocked');
    expect(fetcher).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
