// @vitest-environment node
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  prepareBoundHappyScribeRotation, takeBoundHappyScribeRotation,
  ROTATION_PREPARATION_TTL_MS, type BoundRotationHandle,
} from './happyscribe-bound-rotation';

const originalKey = 'a'.repeat(64);
const replacementKey = 'b'.repeat(64);
const replacementToken = 'SYNTHETIC_NEW_PROVIDER_TOKEN';
function fixture() {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(originalKey, 'hex'), iv);
  const body = Buffer.concat([cipher.update('SYNTHETIC_OLD_PROVIDER_TOKEN'), cipher.final()]);
  return {
    actorId: 'synthetic-admin', organizationId: '12345', recordId: 7,
    storedCiphertext: 'enc:v1:' + [iv, cipher.getAuthTag(), body].map(x => x.toString('base64url')).join('.'),
    originalKey, replacementKey, replacementToken,
  };
}
function decrypt(value: string) {
  const [iv, tag, body] = value.slice(7).split('.').map(x => Buffer.from(x, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(replacementKey, 'hex'), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}
function accepted() {
  return vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [] }));
}
function assertHandle(value: { status: string; activationAuthorized: false }): asserts value is BoundRotationHandle {
  expect(value.status).toBe('PREPARED');
}
afterEach(() => vi.restoreAllMocks());

describe('staged bound rotation preparation', () => {
  it('binds the exact probed token and scope to a frozen, one-use plan', async () => {
    const input = fixture();
    const transport = accepted();
    const handle = await prepareBoundHappyScribeRotation(input, transport);
    assertHandle(handle);
    expect(Object.isFrozen(handle)).toBe(true);
    expect(handle).toEqual({ status: 'PREPARED', activationAuthorized: false });
    expect(transport.mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer ' + replacementToken });
    expect(takeBoundHappyScribeRotation({ ...handle }, input)).toBeNull();
    for (const scope of [
      { ...input, actorId: 'other-admin' }, { ...input, recordId: 8 },
      { ...input, organizationId: '54321' }, { ...input, storedCiphertext: fixture().storedCiphertext },
    ]) expect(takeBoundHappyScribeRotation(handle, scope)).toBeNull();
    const plan = takeBoundHappyScribeRotation(handle, input);
    expect(plan?.expectedCiphertext).toBe(input.storedCiphertext);
    expect(decrypt(plan!.replacementCiphertext)).toBe(replacementToken);
    expect(plan?.activationAuthorized).toBe(false);
    expect(takeBoundHappyScribeRotation(handle, input)).toBeNull();
  });
  it('does not substitute input mutated while the provider call is pending', async () => {
    const input = fixture();
    const snapshot = { ...input };
    let finish!: (response: Response) => void;
    const transport = vi.fn<typeof fetch>().mockImplementation(() =>
      new Promise<Response>(resolve => { finish = resolve; }));
    const pending = prepareBoundHappyScribeRotation(input, transport);
    input.replacementToken = 'SYNTHETIC_DIFFERENT_TOKEN';
    input.organizationId = '99999';
    input.actorId = 'different-actor';
    finish(Response.json({ results: [] }));
    const handle = await pending;
    assertHandle(handle);
    expect(takeBoundHappyScribeRotation(handle, input)).toBeNull();
    const plan = takeBoundHappyScribeRotation(handle, snapshot);
    expect(decrypt(plan!.replacementCiphertext)).toBe(snapshot.replacementToken);
    expect(transport.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: 'Bearer ' + snapshot.replacementToken,
    });
  });
  it('rejects invalid scope or crypto before contacting provider and does not prepare on refusal', async () => {
    const input = fixture();
    const transport = accepted();
    expect(await prepareBoundHappyScribeRotation({ ...input, recordId: 0 }, transport))
      .toEqual({ status: 'INVALID_SCOPE', activationAuthorized: false });
    expect(await prepareBoundHappyScribeRotation({ ...input, originalKey: 'c'.repeat(64) }, transport))
      .toEqual({ status: 'CRYPTO_PREPARATION_FAILED', activationAuthorized: false });
    expect(transport).not.toHaveBeenCalled();
    const failed = await prepareBoundHappyScribeRotation(input,
      vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 403 })));
    expect(failed).toEqual({ status: 'ACCESS_DENIED', activationAuthorized: false });
    expect(takeBoundHappyScribeRotation(failed as BoundRotationHandle, input)).toBeNull();
  });
  it('expires handles using monotonic process time', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const input = fixture();
    const handle = await prepareBoundHappyScribeRotation(input, accepted());
    assertHandle(handle);
    clock.mockReturnValue(1000 + ROTATION_PREPARATION_TTL_MS);
    expect(takeBoundHappyScribeRotation(handle, input)).toBeNull();
    clock.mockReturnValue(1000);
    expect(takeBoundHappyScribeRotation(handle, input)).toBeNull();
  });
});
