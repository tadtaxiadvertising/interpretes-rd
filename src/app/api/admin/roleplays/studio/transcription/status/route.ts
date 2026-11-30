import { NextRequest } from 'next/server';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { getRawPool } from '@/lib/prisma';
import { privateRoleplayResponse } from '@/lib/roleplay/private-response';
import { applyRateLimit, RATE_LIMITS } from '@/lib/security/rate-limit';
import { TranscriptionError } from '@/lib/transcription/groq';
import { readStudioTranscriptionStatus } from '@/lib/transcription/studio-status';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' };

/** Read-only progress for the administrator's own synthetic Studio source. */
export async function GET(req: NextRequest) {
  const auth = await validateAction('admin');
  if ('error' in auth) return privateRoleplayResponse({ error: 'Forbidden' }, { status: 403, headers });
  if (req.headers.has('authorization')) {
    const bearer = await actorFromBearer(req);
    if (!bearer || bearer.role !== 'admin' || bearer.userId !== auth.user.userId) {
      return privateRoleplayResponse({ error: 'Forbidden' }, { status: 403, headers });
    }
  }
  // Same-origin GET requests normally omit Origin; when a browser supplies it,
  // it must match. Sec-Fetch-Site blocks cross-site reads when available.
  const expectedOrigin = process.env.FRONTEND_ORIGIN;
  const origin = req.headers.get('origin');
  const fetchSite = req.headers.get('sec-fetch-site');
  if ((origin && origin !== expectedOrigin) ||
      (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
    return privateRoleplayResponse({ error: 'Origen no permitido.' }, { status: 403, headers });
  }
  const rate = applyRateLimit(req, { ...RATE_LIMITS.sessionAccess, keyPrefix: 'studio-transcription-status' }, auth.user.userId);
  if (!rate.success) return privateRoleplayResponse({ error: 'Demasiadas consultas de estado.' }, { status: 429, headers });
  const sourceId = req.nextUrl.searchParams.get('sourceId') ?? '';
  try {
    const batches = await readStudioTranscriptionStatus(getRawPool(), auth.user.userId, sourceId);
    return privateRoleplayResponse({ success: true, sourceId, batches }, { headers });
  } catch (error) {
    if (error instanceof TranscriptionError && error.code === 'transcription_status_disabled') {
      return privateRoleplayResponse({ error: 'Estado de transcripción desactivado.' }, { status: 503, headers });
    }
    if (error instanceof TranscriptionError && error.code === 'invalid_studio_source') {
      return privateRoleplayResponse({ error: 'Fuente de Studio inválida.' }, { status: 400, headers });
    }
    return privateRoleplayResponse({ error: 'No se pudo leer el estado de transcripción.' }, { status: 422, headers });
  }
}
