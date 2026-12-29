export type SupabaseServerKeyResolution =
  | { ok: true; key: string; source: 'secret' | 'legacy' }
  | { ok: false; reason: 'missing' | 'invalid' };

/** Resolve a privileged server key. Phase A accepts legacy aliases. Pass
 * allowLegacy=false to exercise or perform the future phase-B retirement. */
export function resolveSupabaseServerKey(
  env: Record<string, string | undefined> = process.env,
  allowLegacy = true,
): SupabaseServerKeyResolution {
  const secretKey = env.SUPABASE_SECRET_KEY?.trim();
  if (secretKey) {
    return /^sb_secret_[A-Za-z0-9_-]{20,}$/.test(secretKey)
      ? { ok: true, key: secretKey, source: 'secret' }
      : { ok: false, reason: 'invalid' };
  }
  if (!allowLegacy) return { ok: false, reason: 'missing' };
  const legacyKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim() || env.SUPABASE_SERVICE_KEY?.trim();
  return legacyKey ? { ok: true, key: legacyKey, source: 'legacy' } : { ok: false, reason: 'missing' };
}
