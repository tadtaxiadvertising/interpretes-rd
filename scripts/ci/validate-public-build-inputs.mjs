// Validate public browser build inputs without printing input values.
// Format checks are not proof of issuer, origin ownership or key validity.
import { pathToFileURL } from 'node:url';

function httpsOrigin(value) {
  if (typeof value !== 'string' || value.length > 2048 ||
      !/^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/?$/.test(value) ||
      /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !!url.hostname &&
      !url.username && !url.password && url.pathname === '/' &&
      !url.search && !url.hash;
  } catch { return false; }
}

function publicSupabaseKey(value) {
  if (typeof value !== 'string' || value.length > 8192 || /\s/.test(value)) return false;
  if (/^sb_publishable_[A-Za-z0-9_-]{16,256}$/.test(value)) return true;
  // Legacy Supabase anon JWT: parse claims solely to reject obvious
  // privileged or malformed inputs. This does NOT verify the signature.
  const parts = value.split('.');
  if (parts.length !== 3 || parts.some(p => !/^[A-Za-z0-9_-]+$/.test(p))) return false;
  try {
    const decode = p => {
      const bytes = Buffer.from(p, 'base64url');
      if (bytes.toString('base64url') !== p) throw new Error('invalid encoding');
      return JSON.parse(bytes.toString('utf8'));
    };
    const header = decode(parts[0]);
    const claims = decode(parts[1]);
    return header?.alg === 'HS256' && claims?.role === 'anon' &&
      Buffer.from(parts[2], 'base64url').length === 32 &&
      Buffer.from(parts[2], 'base64url').toString('base64url') === parts[2];
  } catch { return false; }
}

export function validatePublicBuildInputs(env) {
  if (!httpsOrigin(env.NEXT_PUBLIC_SUPABASE_URL)) return 'INVALID_SUPABASE_ORIGIN';
  if (!httpsOrigin(env.NEXT_PUBLIC_API_URL)) return 'INVALID_API_ORIGIN';
  if (!publicSupabaseKey(env.NEXT_PUBLIC_SUPABASE_ANON_KEY)) return 'INVALID_PUBLIC_SUPABASE_KEY';
  const role = env.NEXT_PUBLIC_APP_ROLE ?? '';
  if (typeof role !== 'string' || role.length > 32 ||
      !/^[A-Za-z0-9_-]*$/.test(role) || /\s/.test(role)) return 'INVALID_PUBLIC_APP_ROLE';
  return 'APPROVED_FORMAT';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = validatePublicBuildInputs(process.env);
  if (result !== 'APPROVED_FORMAT') {
    console.error('::error::Public build input rejected (' + result + ').');
    process.exitCode = 78;
  }
}
