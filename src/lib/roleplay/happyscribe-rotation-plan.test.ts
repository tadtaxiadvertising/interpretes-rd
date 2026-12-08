// @vitest-environment node
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { prepareHappyScribeRotation } from './happyscribe-rotation-plan';

const oldKey = 'a'.repeat(64);
const newKey = 'b'.repeat(64);
const oldToken = 'SYNTHETIC_OLD_PROVIDER_TOKEN';
const newToken = 'SYNTHETIC_NEW_PROVIDER_TOKEN';

function fixture(token = oldToken, key = oldKey) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return 'enc:v1:' + [iv, cipher.getAuthTag(), body].map(x => x.toString('base64url')).join('.');
}
function read(value: string, key: string) {
  const [iv, tag, body] = value.slice(7).split('.').map(x => Buffer.from(x, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}
function input() {
  return { storedCiphertext: fixture(), originalKey: oldKey, replacementKey: newKey, replacementToken: newToken };
}

describe('staged HappyScribe rotation preparation', () => {
  it('preserves original ciphertext and returns a new compatible record without authorizing activation', () => {
    const args = input();
    const plan = prepareHappyScribeRotation(args);
    expect(plan.expectedCiphertext).toBe(args.storedCiphertext);
    expect(read(plan.expectedCiphertext, oldKey)).toBe(oldToken);
    expect(read(plan.replacementCiphertext, newKey)).toBe(newToken);
    expect(() => read(plan.replacementCiphertext, oldKey)).toThrow();
    expect(() => read(plan.expectedCiphertext, newKey)).toThrow();
    expect(plan.activationAuthorized).toBe(false);
    expect(plan.providerVerificationRequired).toBe(true);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(JSON.stringify(plan)).not.toContain(oldToken);
    expect(JSON.stringify(plan)).not.toContain(newToken);
    expect(JSON.stringify(plan)).not.toContain(oldKey);
    expect(JSON.stringify(plan)).not.toContain(newKey);
    expect(prepareHappyScribeRotation(args).replacementCiphertext).not.toBe(plan.replacementCiphertext);
  });

  it('rejects a wrong old key, unchanged key or unchanged provider token', () => {
    const args = input();
    expect(() => prepareHappyScribeRotation({ ...args, originalKey: 'c'.repeat(64) })).toThrow('ROTATION_DECRYPTION_FAILED');
    expect(() => prepareHappyScribeRotation({ ...args, replacementKey: oldKey.toUpperCase() })).toThrow('ROTATION_KEY_UNCHANGED');
    expect(() => prepareHappyScribeRotation({ ...args, replacementToken: oldToken })).toThrow('ROTATION_TOKEN_UNCHANGED');
    expect(read(args.storedCiphertext, oldKey)).toBe(oldToken);
  });

  it('rejects malformed keys, invalid token input, noncanonical encoding and tampering', () => {
    const args = input();
    for (const key of ['', 'a'.repeat(63), 'a'.repeat(64) + '\n', 'g'.repeat(64)])
      expect(() => prepareHappyScribeRotation({ ...args, replacementKey: key })).toThrow('ROTATION_KEY_INVALID');
    for (const token of ['', 'short', ' ' + newToken, newToken + '\n', 'a'.repeat(2049), 'synthetic\u0000token'])
      expect(() => prepareHappyScribeRotation({ ...args, replacementToken: token })).toThrow('ROTATION_TOKEN_INVALID');
    const [iv, tag, body] = args.storedCiphertext.slice(7).split('.');
    const changedTag = (tag[0] === 'A' ? 'B' : 'A') + tag.slice(1);
    for (const value of ['enc:v2:' + iv + '.' + tag + '.' + body, 'enc:v1:' + iv + '=.' + tag + '.' + body])
      expect(() => prepareHappyScribeRotation({ ...args, storedCiphertext: value })).toThrow('ROTATION_CIPHERTEXT_INVALID');
    expect(() => prepareHappyScribeRotation({ ...args, storedCiphertext: 'enc:v1:' + iv + '.' + changedTag + '.' + body })).toThrow('ROTATION_DECRYPTION_FAILED');
  });
});
