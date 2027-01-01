export type SupabasePublicKeyResolution =
  | { ok: true; key: string; source: 'publishable' | 'legacy' }
  | { ok: false; reason: 'missing' | 'invalid' };

function hasPrivilegedLegacyJwtRole(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 3 || !parts[1]) return value.startsWith('eyJ');
  try {
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='))) as { role?: unknown };
    return payload.role === 'service_role' || payload.role === 'supabase_admin';
  } catch {
    return value.startsWith('eyJ');
  }
}

/** Resolve only public API keys. A configured new name never silently falls
 * back when malformed, and privileged server keys are rejected in public slots. */
export function resolveSupabasePublicKey(
  publishableRaw: string | undefined,
  legacyAnonRaw: string | undefined,
): SupabasePublicKeyResolution {
  const publishable = publishableRaw?.trim();
  if (publishable) {
    return /^sb_publishable_[A-Za-z0-9_-]+$/.test(publishable)
      ? { ok: true, key: publishable, source: 'publishable' }
      : { ok: false, reason: 'invalid' };
  }

  const legacy = legacyAnonRaw?.trim();
  if (!legacy) return { ok: false, reason: 'missing' };
  if (legacy.startsWith('sb_secret_') || hasPrivilegedLegacyJwtRole(legacy)) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, key: legacy, source: 'legacy' };
}
