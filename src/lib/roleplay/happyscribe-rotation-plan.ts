import 'server-only';
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';

// Staged pure preparation only: no database, provider, environment reads,
// server action, endpoint or CLI. Do not wire to runtime during the freeze.
const PREFIX = 'enc:v1:';
const KEY_FORMAT = /^[0-9a-fA-F]{64}$/;
const MAX_TOKEN_LENGTH = 2048;

export type HappyScribeRotationPlan = Readonly<{
  expectedCiphertext: string;
  replacementCiphertext: string;
  activationAuthorized: false;
  providerVerificationRequired: true;
}>;

function parseKey(value: string): Buffer {
  if (typeof value !== 'string' || value.length !== 64 || !KEY_FORMAT.test(value))
    throw new Error('ROTATION_KEY_INVALID');
  return Buffer.from(value, 'hex');
}

function decodePart(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('ROTATION_CIPHERTEXT_INVALID');
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.toString('base64url') !== value) throw new Error('ROTATION_CIPHERTEXT_INVALID');
  return decoded;
}

function readCiphertext(value: string, key: Buffer): Buffer {
  if (typeof value !== 'string' || value.length > 12000 || !value.startsWith(PREFIX))
    throw new Error('ROTATION_CIPHERTEXT_INVALID');
  const parts = value.slice(PREFIX.length).split('.');
  if (parts.length !== 3) throw new Error('ROTATION_CIPHERTEXT_INVALID');
  const [iv, tag, body] = parts.map(decodePart);
  if (iv.length !== 12 || tag.length !== 16 || !body.length)
    throw new Error('ROTATION_CIPHERTEXT_INVALID');
  let first: Buffer | undefined;
  let last: Buffer | undefined;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    first = decipher.update(body);
    last = decipher.final();
    return Buffer.concat([first, last]);
  } catch {
    throw new Error('ROTATION_DECRYPTION_FAILED');
  } finally {
    first?.fill(0);
    last?.fill(0);
  }
}

function writeCiphertext(token: Buffer, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const content = Buffer.concat([cipher.update(token), cipher.final()]);
  return PREFIX + [iv, cipher.getAuthTag(), content].map(part => part.toString('base64url')).join('.');
}

export function prepareHappyScribeRotation(input: {
  storedCiphertext: string;
  originalKey: string;
  replacementKey: string;
  replacementToken: string;
}): HappyScribeRotationPlan {
  const buffers: Buffer[] = [];
  try {
    const original = parseKey(input.originalKey);
    buffers.push(original);
    const replacement = parseKey(input.replacementKey);
    buffers.push(replacement);
    if (timingSafeEqual(original, replacement)) throw new Error('ROTATION_KEY_UNCHANGED');
    const token = input.replacementToken;
    if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH ||
        token.length < 8 || token.trim() !== token || /[\u0000-\u001f\u007f]/.test(token))
      throw new Error('ROTATION_TOKEN_INVALID');
    const nextToken = Buffer.from(token, 'utf8');
    buffers.push(nextToken);
    const oldToken = readCiphertext(input.storedCiphertext, original);
    buffers.push(oldToken);
    if (oldToken.length === nextToken.length && timingSafeEqual(oldToken, nextToken))
      throw new Error('ROTATION_TOKEN_UNCHANGED');
    const replacementCiphertext = writeCiphertext(nextToken, replacement);
    const verified = readCiphertext(replacementCiphertext, replacement);
    buffers.push(verified);
    if (verified.length !== nextToken.length || !timingSafeEqual(verified, nextToken))
      throw new Error('ROTATION_VERIFICATION_FAILED');
    // Ciphertexts are private too: the plan is for trusted server-side use
    // only. The caller must not log/serialize it or write it without a CAS.
    return Object.freeze({
      expectedCiphertext: input.storedCiphertext,
      replacementCiphertext,
      activationAuthorized: false,
      providerVerificationRequired: true,
    });
  } finally {
    // Best-effort cleanup of owned buffers; JS strings cannot be wiped.
    for (const buffer of buffers) buffer.fill(0);
  }
}
