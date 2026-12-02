import { NextRequest } from 'next/server';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { privateRoleplayResponse } from '@/lib/roleplay/private-response';
import { applyRateLimit, RATE_LIMITS } from '@/lib/security/rate-limit';
import { readBoundedMultipartFormData, MultipartBodyTooLargeError } from '@/lib/roleplay-studio/bounded-multipart';
import { getRuntimeTranscriptionManager } from '@/lib/transcription/runtime';
import { getTranscriptionAdminStatus } from '@/lib/transcription/admin-status';
import { inspectTranscriptionMp3 } from '@/lib/transcription/inspect-audio';
import { exportTranscriptSubtitles } from '@/lib/transcription/subtitles';
import { TranscriptionError } from '@/lib/transcription/groq';

export const runtime = 'nodejs';
export const maxDuration = 180;
const MAX_BYTES = 15 * 1024 * 1024;
let active = false;
const fail = (error: string, status: number, code?: string) =>
  privateRoleplayResponse(code ? {error,code} : {error},{status});
const configurationErrors = new Set([
  'disabled','free_tier_unconfirmed','external_processing_unapproved','unsupported_provider',
  'unsupported_model','missing_credentials','quota_limits_unconfirmed','invalid_quota_configuration',
  'invalid_provider_registry','invalid_provider_priority','vault_selection_blocked',
  'vault_selection_required','vault_selection_unavailable','quota_ledger_unavailable',
]);

/** Admin-only, read-only composition check. Does not reserve quota or call Groq. */
export async function GET(req: NextRequest) {
  const auth = await validateAction('admin');
  if ('error' in auth) return fail('Forbidden',403);
  if (req.headers.has('authorization')) {
    const bearer = await actorFromBearer(req);
    if (!bearer || bearer.role !== 'admin' || bearer.userId !== auth.user.userId) return fail('Forbidden',403);
  }
  const origin = process.env.FRONTEND_ORIGIN;
  const suppliedOrigin = req.headers.get('origin');
  const fetchSite = req.headers.get('sec-fetch-site');
  if ((suppliedOrigin && suppliedOrigin !== origin) ||
      (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) return fail('Origen no permitido.',403);
  const rate = applyRateLimit(req,{...RATE_LIMITS.sessionAccess,maxRequests:10,keyPrefix:'studio-transcription-readiness'},auth.user.userId);
  if (!rate.success) return fail('Demasiadas consultas de configuración.',429);
  if (process.env.TRANSCRIPTION_STUDIO_PILOT_ENABLED !== 'true' ||
      process.env.TRANSCRIPTION_ENABLED !== 'true') return fail('Transcripción piloto desactivada.',503,'TRANSCRIPTION_DISABLED');
  if (active) return fail('Hay una transcripción en curso.',503,'TRANSCRIPTION_BUSY');
  try {
    if (!origin) throw new Error('origin');
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.origin !== origin || !['http:', 'https:'].includes(parsedOrigin.protocol)) throw new Error('origin');
    await getRuntimeTranscriptionManager();
    if (new URL(req.url).searchParams.get('details') === '1') {
      const adminStatus = getTranscriptionAdminStatus(process.env);
      return privateRoleplayResponse({
        success: true,
        configurationReady: true,
        providerVerified: false,
        provider: adminStatus.provider,
        model: adminStatus.audioModel,
        credentialSource: adminStatus.credentialSource,
        limits: adminStatus.limits,
        privateFlowEnabled: adminStatus.privateFlowEnabled,
      });
    }
    return privateRoleplayResponse({success:true,configurationReady:true,providerVerified:false});
  } catch {
    return fail('Configuración de transcripción no disponible.',503,'TRANSCRIPTION_CONFIGURATION_UNAVAILABLE');
  }
}

/** Explicit admin pilot for non-sensitive, synthetic MP3 only; no persistence or automatic retry. */
export async function POST(req: NextRequest) {
  const auth = await validateAction('admin');
  if ('error' in auth) return fail('Forbidden',403);
  if (req.headers.has('authorization')) {
    const bearer = await actorFromBearer(req);
    if (!bearer || bearer.role !== 'admin' || bearer.userId !== auth.user.userId) return fail('Forbidden',403);
  }
  if (process.env.TRANSCRIPTION_STUDIO_PILOT_ENABLED !== 'true' ||
      process.env.TRANSCRIPTION_ENABLED !== 'true') return fail('Transcripción piloto desactivada.',503,'TRANSCRIPTION_DISABLED');
  // Explicit same-origin request; no cross-site form submission.
  const origin = process.env.FRONTEND_ORIGIN;
  if (!origin || req.headers.get('origin') !== origin || req.headers.get('x-transcription-consent') !== 'synthetic-only') return fail('Consentimiento requerido.',403);
  const rate = applyRateLimit(req,{...RATE_LIMITS.audioUpload,maxRequests:2,keyPrefix:'studio-transcription-pilot'},auth.user.userId);
  if (!rate.success) return fail('Demasiadas solicitudes.',429);
  if (active) return fail('Hay una transcripción en curso.',503,'TRANSCRIPTION_BUSY');
  active = true;
  try {
    const manager = await getRuntimeTranscriptionManager();
    const data = await readBoundedMultipartFormData(req,MAX_BYTES+100_000);
    const audio = data.get('audio');
    if (!(audio instanceof File) || audio.size < 1 || audio.size > MAX_BYTES ||
        !/\.mp3$/i.test(audio.name) || !['','audio/mpeg','audio/mp3'].includes(audio.type)) return fail('Selecciona un MP3 de hasta 15 MiB.',400);
    const duration = await inspectTranscriptionMp3(audio,req.signal);
    if (req.signal.aborted) return fail('Solicitud cancelada.',499);
    // Do not forward an original filename or any client-provided metadata.
    const result = await manager.transcribe({audio,filename:'pilot.mp3',signal:req.signal,preciseTurns:true},duration);
    // Clamp minor Whisper frame-tail overshoot onto the decoded duration without inventing timestamps.
    const normalizedSegments = result.segments
      .map(s => (s.start < duration && s.end > duration && s.end <= duration + 1.5
        ? { start: s.start, end: duration, text: s.text }
        : s))
      .filter(s => s.text.trim().length > 0 && Math.round(s.end * 1000) > Math.round(s.start * 1000));
    const srt = exportTranscriptSubtitles(normalizedSegments,'srt');
    return privateRoleplayResponse({success:true,provider:result.provider,durationSeconds:duration,text:result.text,srt,notice:'Revisa los tiempos y hablantes manualmente. No se guardó el audio ni la transcripción en la plataforma.'},{headers:{'Cache-Control':'private, no-store',Vary:'Cookie'}});
  } catch (error) {
    if (error instanceof MultipartBodyTooLargeError) return fail('El MP3 supera el límite permitido.',413);
    if (error instanceof TranscriptionError && ['all_local_quotas_exhausted','quota_exhausted'].includes(error.code)) return fail('Cuota agotada; no se reenviará automáticamente.',429);
    if (error instanceof TranscriptionError) {
      if (configurationErrors.has(error.code)) return fail('Configuración de transcripción o registro de cuota no disponible.',503,'TRANSCRIPTION_CONFIGURATION_UNAVAILABLE');
      if (error.code === 'provider_error' && (error.status === 401 || error.status === 403)) return fail('Groq rechazó las credenciales o los permisos.',502,'TRANSCRIPTION_PROVIDER_AUTH');
      if (error.code === 'provider_error' && error.status !== undefined && error.status >= 500) return fail('Groq no está disponible temporalmente.',502,'TRANSCRIPTION_PROVIDER_UNAVAILABLE');
      if (error.code === 'provider_error' && error.status !== undefined && error.status >= 400 && error.status < 500) return fail('Groq rechazó el formato o la solicitud del audio.',422,'TRANSCRIPTION_PROVIDER_REJECTED');
      if (error.code === 'invalid_response') return fail('Groq devolvió una respuesta incompleta o inesperada.',502,'TRANSCRIPTION_PROVIDER_INVALID_RESPONSE');
      if (error.code === 'provider_failure') return fail('Error de conexión con Groq. No se reenviará automáticamente.',502,'TRANSCRIPTION_NETWORK_ERROR');
      if (error.code === 'missing_segments') return fail('No se detectó habla utilizable en el audio (transcripción vacía).',422,'TRANSCRIPTION_EMPTY');
      if (error.code === 'invalid_segment') return fail('Groq devolvió segmentos de tiempo incompatibles; no se modificó el editor.',422,'TRANSCRIPTION_INVALID_SEGMENTS');
      if (error.code === 'audio_inspection_failed' || error.code === 'audio_inspection_unavailable') return fail('No se pudo decodificar el archivo MP3. Comprueba que el audio sea válido.',422,'TRANSCRIPTION_AUDIO_INVALID');
    }
    return fail('No se pudo completar la transcripción. Comprueba la configuración antes de repetir.',422);
  } finally { active = false; }
}
