import { NextRequest } from 'next/server';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { getRawPool } from '@/lib/prisma';
import { privateRoleplayResponse } from '@/lib/roleplay/private-response';
import { applyRateLimit, RATE_LIMITS } from '@/lib/security/rate-limit';
import { TranscriptionError } from '@/lib/transcription/groq';
import { getRuntimeTextReviewer } from '@/lib/transcription/runtime';
import { reviewStudioTranscription } from '@/lib/transcription/studio-text-review';

export const runtime = 'nodejs';
export const maxDuration = 90;

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' };
const MAX_BODY_BYTES = 4_096;
const fail = (error: string, status: number) => privateRoleplayResponse({ error }, { status, headers });

type BoundedBody = { kind: 'ok'; value: unknown } | { kind: 'invalid' } | { kind: 'too-large' };

// Bounded before JSON.parse so a malformed client cannot allocate an unbounded
// body on the shared VPS. The declared length is a fast path, not the authority.
async function readBoundedJson(req: NextRequest): Promise<BoundedBody> {
  const body = req.body;
  if (!body) return { kind: 'invalid' };
  const declared = req.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) {
    try { await body.cancel(); } catch { /* Preserve size-limit failure. */ }
    return { kind: 'too-large' };
  }
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = body.getReader();
  } catch {
    return { kind: 'invalid' };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        try { await reader.cancel(); } catch { /* Preserve size-limit failure. */ }
        return { kind: 'too-large' };
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { kind: 'ok', value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(merged)) };
  } catch {
    try { await reader.cancel(); } catch { /* Never log request contents. */ }
    return { kind: 'invalid' };
  } finally {
    reader.releaseLock();
  }
}

// Explicit, human-triggered review. Nothing here runs automatically or applies
// suggestions; the provider is only constructed when the flags are enabled.
export async function POST(req: NextRequest) {
  const auth = await validateAction('admin');
  if ('error' in auth) return fail('Forbidden', 403);
  if (req.headers.has('authorization')) {
    const bearer = await actorFromBearer(req);
    if (!bearer || bearer.role !== 'admin' || bearer.userId !== auth.user.userId) return fail('Forbidden', 403);
  }
  const expectedOrigin = process.env.FRONTEND_ORIGIN;
  if (!expectedOrigin || req.headers.get('origin') !== expectedOrigin) {
    return fail('Origen no permitido.', 403);
  }
  if (process.env.TRANSCRIPTION_ENABLED !== 'true' || process.env.TRANSCRIPTION_TEXT_ENABLED !== 'true' ||
      process.env.TRANSCRIPTION_STORAGE_MAINTENANCE === 'true') {
    return fail('Revisión de texto desactivada.', 503);
  }
  const rate = applyRateLimit(
    req,
    { ...RATE_LIMITS.sessionAccess, maxRequests: 6, keyPrefix: 'studio-text-review' },
    auth.user.userId,
  );
  if (!rate.success) return fail('Demasiadas revisiones de texto.', 429);
  const parsed = await readBoundedJson(req);
  if (parsed.kind !== 'ok') return fail('Solicitud inválida.', parsed.kind === 'too-large' ? 413 : 400);
  const body = parsed.value;
  if (!body || typeof body !== 'object') return fail('Solicitud inválida.', 400);
  const input = body as { sourceId?: unknown; batchId?: unknown };
  if (typeof input.sourceId !== 'string' ||
      (input.batchId !== undefined && input.batchId !== null && typeof input.batchId !== 'string')) {
    return fail('Solicitud inválida.', 400);
  }
  const batchId = typeof input.batchId === 'string' ? input.batchId : null;
  try {
    const reviewer = getRuntimeTextReviewer();
    const result = await reviewStudioTranscription(
      getRawPool(), reviewer, auth.user.userId, input.sourceId, batchId,
    );
    return privateRoleplayResponse({ success: true, ...result }, { headers });
  } catch (error) {
    if (error instanceof TranscriptionError) {
      if (error.code === 'text_review_disabled' || error.code === 'text_vault_selection_unverified' ||
          error.code === 'free_tier_unconfirmed' || error.code === 'external_text_unapproved' ||
          error.code === 'missing_credentials' || error.code === 'text_quota_unconfirmed' ||
          error.code === 'invalid_text_quota_configuration' || error.code === 'text_quota_unavailable') {
        return fail('Revisión de texto no configurada.', 503);
      }
      if (error.code === 'invalid_studio_source') return fail('Fuente de Studio inválida.', 400);
      if (error.code === 'transcript_not_ready') return fail('La transcripción aún no está lista para revisión.', 409);
      if (error.code === 'transcript_review_too_large') {
        return fail('El texto supera el límite de revisión; divide el audio.', 413);
      }
      if (error.code === 'local_text_quota_exhausted' || error.code === 'quota_exhausted') {
        return fail('Cuota de revisión de texto agotada. No se reenviará automáticamente.', 429);
      }
    }
    return fail('No se pudo revisar el texto. No se reenviará automáticamente.', 422);
  }
}
