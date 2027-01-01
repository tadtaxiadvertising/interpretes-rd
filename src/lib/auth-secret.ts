import { createHash, randomBytes } from 'node:crypto';

/** AUTH_SECRET is independent from persistent encryption keys. */
export function resolveAuthSecret(env: Record<string, string | undefined>): string | undefined {
  const configured = env.AUTH_SECRET?.trim();
  if (configured) return configured;
  // Transitional compatibility preserves the currently deployed Auth.js
  // signing material until operators set AUTH_SECRET explicitly. Remove this
  // path only after the explicit value has been matched and deployed.
  const legacyEncryptionKey = env.ENCRYPTION_KEY;
  if (legacyEncryptionKey) {
    return createHash('sha256').update(legacyEncryptionKey).digest('hex').slice(0, 32);
  }
  if (env.NODE_ENV !== 'production') return randomBytes(32).toString('hex');
  return undefined;
}
