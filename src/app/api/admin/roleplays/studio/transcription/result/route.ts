import { NextRequest } from 'next/server';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { getRawPool } from '@/lib/prisma';
import { privateRoleplayResponse } from '@/lib/roleplay/private-response';
import { applyRateLimit, RATE_LIMITS } from '@/lib/security/rate-limit';
import { TranscriptionError } from '@/lib/transcription/groq';
import { readStudioTranscriptionResult } from '@/lib/transcription/studio-result';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' };

/** Read-only SRT for a fully reconstructed, owner-bound synthetic source. */
export async function GET(req: NextRequest) {
  const auth = await validateAction('admin');
  if ('error' in auth) return privateRoleplayResponse({ error: 'Forbidden' }, { status: 403, headers });
  if (req.headers.has('authorization')) {
    const bearer = await actorFromBearer(req);
    if (!bearer || bearer.role !== 'admin' || bearer.userId !== auth.user.userId) {
      return privateRoleplayResponse({ error: 'Forbidden' }, { status: 403, headers });
    }
  }
  const expectedOrigin = process.env.FRONTEND_ORIGIN;
  const origin = req.headers.get('origin');
  const fetchSite = req.headers.get('sec-fetch-site');
  if ((origin && origin !== expectedOrigin) ||
      (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
    return privateRoleplayResponse({ error: 'Origen no permitido.' }, { status: 403, headers });
  }
  const rate = applyRateLimit(req, { ...RATE_LIMITS.sessionAccess, keyPrefix: 'studio-transcription-result' }, auth.user.userId);
  if (!rate.success) return privateRoleplayResponse({ error: 'Demasiadas consultas de resultado.' }, { status: 429, headers });
  const sourceId = req.nextUrl.searchParams.get('sourceId') ?? '';
  const batchId = req.nextUrl.searchParams.get('batchId');
  try {
    const result = await readStudioTranscriptionResult(getRawPool(), auth.user.userId, sourceId, batchId);
    return privateRoleplayResponse({ success: true, ...result }, { headers });
  } catch (error) {
    if (error instanceof TranscriptionError && error.code === 'transcription_result_disabled') {
      return privateRoleplayResponse({ error: 'Resultado de transcripción desactivado.' }, { status: 503, headers });
    }
    if (error instanceof TranscriptionError && error.code === 'invalid_studio_source') {
      return privateRoleplayResponse({ error: 'Fuente de Studio inválida.' }, { status: 400, headers });
    }
    if (error instanceof TranscriptionError && error.code === 'transcript_not_ready') {
      return privateRoleplayResponse({ error: 'La transcripción aún no está lista para revisión.' }, { status: 409, headers });
    }
    return privateRoleplayResponse({ error: 'No se pudo leer el resultado de transcripción.' }, { status: 422, headers });
  }
}
