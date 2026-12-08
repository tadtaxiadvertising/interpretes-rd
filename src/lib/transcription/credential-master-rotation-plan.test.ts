// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { openGroqCredential, sealGroqCredential } from './credential-crypto';
import { prepareGroqMasterRotation } from './credential-master-rotation-plan';

const oldMaster = 'a'.repeat(64);
const newMaster = 'b'.repeat(64);
const oldToken = 'SYNTHETIC_OLD_GROQ_TOKEN';
const newToken = 'SYNTHETIC_NEW_GROQ_TOKEN';
const revision = '11111111-1111-4111-8111-111111111111';
function fixture() {
  return {
    revision, sealedKey: sealGroqCredential(oldToken, revision, oldMaster),
    originalMaster: oldMaster, replacementMaster: newMaster,
    replacementToken: newToken, model: 'whisper-large-v3-turbo' as const,
  };
}
function response(model = 'whisper-large-v3-turbo') {
  return Response.json({ object: 'list', data: [{ id: model, active: true }] });
}
describe('staged Groq master rotation preparation', () => {
  it('binds replacement ciphertext to a new revision and the probed token', async () => {
    const input = fixture();
    const transport = vi.fn<typeof fetch>().mockResolvedValue(response());
    const result = await prepareGroqMasterRotation(input, transport);
    expect(result.status).toBe('PREPARED');
    if (result.status !== 'PREPARED') throw new Error('unexpected preparation failure');
    expect(result.expectedRevision).toBe(revision);
    expect(result.expectedSealedKey).toBe(input.sealedKey);
    expect(result.replacementRevision).not.toBe(revision);
    expect(openGroqCredential(result.replacementSealedKey, result.replacementRevision, newMaster)).toBe(newToken);
    expect(openGroqCredential(result.replacementSealedKey, revision, newMaster)).toBeNull();
    expect(openGroqCredential(result.replacementSealedKey, result.replacementRevision, oldMaster)).toBeNull();
    expect(openGroqCredential(input.sealedKey, revision, oldMaster)).toBe(oldToken);
    expect(result.activationAuthorized).toBe(false);
    expect(result.selectionMustBeInvalidated).toBe(true);
    expect(Object.isFrozen(result)).toBe(true);
    for (const secret of [oldToken, newToken, oldMaster, newMaster])
      expect(JSON.stringify(result)).not.toContain(secret);
    expect(transport).toHaveBeenCalledOnce();
    expect(transport.mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer ' + newToken });
  });

  it('rejects malformed or unchanged inputs before probing', async () => {
    const input = fixture();
    const transport = vi.fn<typeof fetch>();
    for (const invalid of [
      { ...input, replacementMaster: oldMaster.toUpperCase() },
      { ...input, replacementMaster: newMaster + '\n' },
      { ...input, replacementToken: newToken + '\n' },
      { ...input, revision: revision + '\n' },
    ]) expect(await prepareGroqMasterRotation(invalid, transport)).toMatchObject({ status: 'INVALID_INPUT' });
    expect(await prepareGroqMasterRotation({ ...input, originalMaster: 'c'.repeat(64) }, transport))
      .toMatchObject({ status: 'ORIGINAL_UNAVAILABLE' });
    expect(await prepareGroqMasterRotation({ ...input, replacementToken: oldToken }, transport))
      .toMatchObject({ status: 'UNCHANGED_TOKEN' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('produces no replacement plan on refusal or absent requested model', async () => {
    const input = fixture();
    for (const res of [new Response(null, { status: 401 }), response('whisper-large-v3')]) {
      expect(await prepareGroqMasterRotation(input, vi.fn<typeof fetch>().mockResolvedValue(res)))
        .toEqual({ status: 'VERIFICATION_FAILED', activationAuthorized: false });
    }
    expect(openGroqCredential(input.sealedKey, revision, oldMaster)).toBe(oldToken);
  });

  it('snapshots the exact candidate across the pending probe', async () => {
    const input = fixture();
    let finish!: (value: Response) => void;
    const transport = vi.fn<typeof fetch>().mockImplementation(() =>
      new Promise<Response>(resolve => { finish = resolve; }));
    const pending = prepareGroqMasterRotation(input, transport);
    input.replacementToken = 'SYNTHETIC_DIFFERENT_TOKEN';
    finish(response());
    const result = await pending;
    if (result.status !== 'PREPARED') throw new Error('unexpected preparation failure');
    expect(openGroqCredential(result.replacementSealedKey, result.replacementRevision, newMaster)).toBe(newToken);
    expect(transport.mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer ' + newToken });
  });
});
