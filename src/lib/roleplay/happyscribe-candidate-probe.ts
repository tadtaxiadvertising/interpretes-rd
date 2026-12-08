import 'server-only';
import { isValidHappyScribeProbe } from './happyscribe-probe';

// Staged helper: no default transport, persistence, runtime wiring or UI.
// The injected transport must be trusted and honor RequestInit, including abort.
export type CandidateProbeResult = Readonly<{
  status: 'LISTING_ACCEPTED' | 'INVALID_INPUT' | 'ACCESS_DENIED' |
    'RATE_LIMITED' | 'UPSTREAM_UNAVAILABLE' | 'INVALID_RESPONSE';
  activationAuthorized: false;
}>;

const result = (status: CandidateProbeResult['status']): CandidateProbeResult =>
  Object.freeze({ status, activationAuthorized: false });

export async function probeHappyScribeRotationCandidate(input: {
  token: string;
  organizationId: string;
}, transport: typeof fetch): Promise<CandidateProbeResult> {
  const { token, organizationId } = input;
  if (typeof token !== 'string' || token.length < 8 || token.length > 2048 ||
      token.trim() !== token || /[^\x21-\x7e]/.test(token) ||
      typeof organizationId !== 'string' || !/^\d{1,30}$/.test(organizationId) ||
      /\D/.test(organizationId)) return result('INVALID_INPUT');

  // Fixed provider URL, read-only minimal listing, no redirects or retries.
  const url = new URL('https://www.happyscribe.com/api/v1/transcriptions');
  url.searchParams.set('organization_id', organizationId);
  url.searchParams.set('page', '0');
  url.searchParams.set('per_page', '1');
  try {
    const response = await transport(url, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (response.redirected || response.status !== 200) {
      try { await response.body?.cancel(); } catch { /* Do not expose response details. */ }
      if (response.redirected) return result('INVALID_RESPONSE');
      if (response.status === 401 || response.status === 403) return result('ACCESS_DENIED');
      if (response.status === 429) return result('RATE_LIMITED');
      return result('UPSTREAM_UNAVAILABLE');
    }
    return result(await isValidHappyScribeProbe(response) ? 'LISTING_ACCEPTED' : 'INVALID_RESPONSE');
  } catch {
    // Never forward transport exceptions, request headers, URLs or provider data.
    return result('UPSTREAM_UNAVAILABLE');
  }
}
