import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { getRawPool } from '@/lib/prisma';
import { privateRoleplayResponse } from '@/lib/roleplay/private-response';
import { applyRateLimit, RATE_LIMITS } from '@/lib/security/rate-limit';
import {
  MultipartBodyIdleTimeoutError,
  MultipartBodyTooLargeError,
  readBoundedMultipartFormData,
} from '@/lib/roleplay-studio/bounded-multipart';
import { TranscriptionError } from '@/lib/transcription/groq';
import {
  createStudioSourceStorage,
  STUDIO_SOURCE_MAX_BYTES,
  STUDIO_SOURCE_MIME,
} from '@/lib/transcription/private-source';
import { uploadPrivateStudioSource } from '@/lib/transcription/private-source-upload';

export const runtime = 'nodejs';
export const maxDuration = 180;

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' };
type StudioFormat = keyof typeof STUDIO_SOURCE_MIME;
const formatByMime = new Map<string, StudioFormat>(
  Object.entries(STUDIO_SOURCE_MIME).map(([format, mime]) => [mime, format as StudioFormat]),
);
formatByMime.set('audio/mp3', 'mp3');
formatByMime.set('audio/x-wav', 'wav');
// Process-local guard; the database reservation remains the durable authority.
const inFlight = new Set<string>();

const fail = (error: string, status: number) => privateRoleplayResponse({ error }, { status, headers });

/** Stage one synthetic Studio source; never returns storage URLs or audio bytes. */
export async function POST(req: NextRequest) {
  const auth = await validateAction('admin');
  if ('error' in auth) return fail('Forbidden', 403);
  if (req.headers.has('authorization')) {
    const bearer = await actorFromBearer(req);
    if (!bearer || bearer.role !== 'admin' || bearer.userId !== auth.user.userId) return fail('Forbidden', 403);
  }
  const origin = process.env.FRONTEND_ORIGIN;
  if (!origin || req.headers.get('origin') !== origin ||
      req.headers.get('x-transcription-consent') !== 'synthetic-only') {
    return fail('Consentimiento sintético y origen válido requeridos.', 403);
  }
  if (process.env.TRANSCRIPTION_ENABLED !== 'true' ||
      process.env.TRANSCRIPTION_PRIVATE_SOURCE_ENABLED !== 'true' ||
      process.env.TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED !== 'true' ||
      process.env.TRANSCRIPTION_STORAGE_APPROVED !== 'true' ||
      process.env.TRANSCRIPTION_STORAGE_MAINTENANCE === 'true') {
    return fail('Carga privada desactivada.', 503);
  }
  const rate = applyRateLimit(
    req,
    { ...RATE_LIMITS.audioUpload, maxRequests: 2, keyPrefix: 'studio-source-upload' },
    auth.user.userId,
  );
  if (!rate.success) return fail('Demasiadas cargas.', 429);
  const userId = auth.user.userId;
  if (inFlight.has(userId)) return fail('Hay una carga en curso.', 409);
  inFlight.add(userId);
  try {
    const data = await readBoundedMultipartFormData(req, STUDIO_SOURCE_MAX_BYTES + 100_000, 30_000);
    const audio = data.get('audio');
    if (!(audio instanceof File) || audio.size < 1 || audio.size > STUDIO_SOURCE_MAX_BYTES) {
      return fail('Selecciona un audio sintético de hasta 32 MiB.', 400);
    }
    const format = formatByMime.get(audio.type.toLowerCase());
    if (!format) return fail('Formato de audio no permitido.', 400);
    if (req.signal.aborted) return fail('Solicitud cancelada.', 499);
    const { storage, projectUrl } = createStudioSourceStorage(req.signal);
    const result = await uploadPrivateStudioSource(
      getRawPool(), storage, projectUrl,
      { userId, role: 'admin' },
      { id: randomUUID(), audio, format, syntheticConfirmed: true },
      process.env, req.signal,
    );
    return privateRoleplayResponse({ success: true, id: result.id, status: result.status }, { headers });
  } catch (error) {
    if (error instanceof MultipartBodyTooLargeError) return fail('El audio supera el límite permitido.', 413);
    if (error instanceof MultipartBodyIdleTimeoutError) return fail('Carga interrumpida por inactividad.', 408);
    if (error instanceof TranscriptionError && error.code === 'storage_reservation_denied') {
      return fail('Presupuesto de almacenamiento agotado; no se reintentará automáticamente.', 409);
    }
    if (error instanceof TranscriptionError && error.code === 'studio_upload_blocked') {
      return fail('Carga bloqueada por la configuración de almacenamiento.', 422);
    }
    return fail('No se pudo guardar la fuente sintética. La reserva permanece registrada; no repitas la carga ciegamente.', 422);
  } finally {
    inFlight.delete(userId);
  }
}
