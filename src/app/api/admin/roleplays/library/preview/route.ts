import { NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { getAdminReviewUrl } from '@/lib/roleplay';
import { getReusableRoleplayAudio, getRoleplaySnapshotHash } from '@/lib/roleplay-library';
import { privateRoleplayResponse } from '@/lib/roleplay/private-response';
import { ROLEPLAY_MAX_SCENARIOS } from '@/lib/roleplay-limits';

export const dynamic = 'force-dynamic';

/** Renew only one server-resolved audio reference. Never accept a storage path
 * or extend access to an archived, modified or otherwise unavailable snapshot. */
export async function POST(req: NextRequest) {
  try {
    const auth = await validateAction('admin');
    if ('error' in auth) return privateRoleplayResponse({ success: false, error: 'Acceso denegado.' }, { status: 403 });
    if (req.headers.has('authorization')) {
      const bearer = await actorFromBearer(req);
      if (!bearer || bearer.role !== 'admin' || bearer.userId !== auth.user.userId)
        return privateRoleplayResponse({ success: false, error: 'Acceso denegado.' }, { status: 403 });
    }
    const payload: unknown = await req.json().catch(() => null);
    if (!payload || typeof payload !== 'object' ||
        !('sourceSessionId' in payload) || typeof payload.sourceSessionId !== 'string' ||
        !/^[a-zA-Z0-9_-]{5,120}$/.test(payload.sourceSessionId) ||
        !('fingerprint' in payload) || typeof payload.fingerprint !== 'string' ||
        !/^[a-f0-9]{64}$/.test(payload.fingerprint) ||
        !('index' in payload) || typeof payload.index !== 'number' ||
        !Number.isInteger(payload.index) || payload.index < 0 || payload.index >= ROLEPLAY_MAX_SCENARIOS) {
      return privateRoleplayResponse({ success: false, error: 'Solicitud de audio inválida.' }, { status: 400 });
    }
    const storageUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
    if (!storageUrl) return privateRoleplayResponse({ success: false, error: 'Almacenamiento no disponible.' }, { status: 503 });
    const source = await prisma.roleplaySession.findUnique({
      where: { id: payload.sourceSessionId },
      select: { status: true, scenarios: { orderBy: { order: 'asc' }, select: {
        order: true, title: true, baseAudioUrl: true, durationLimitSec: true, scriptPrompt: true,
        studioTurn: true, studioSpeaker: true, studioLanguage: true,
        sourceStartSec: true, sourceEndSec: true, expectedKeys: true,
      } } },
    });
    const unavailable = () => privateRoleplayResponse({ success: false, error: 'La plantilla ya no está disponible para esta revisión.' }, { status: 409 });
    if (!source || source.status === 'DRAFT' || source.status === 'CANCELLED') return unavailable();
    const reusable = getReusableRoleplayAudio(source.scenarios, storageUrl);
    if (!reusable || !source.scenarios[payload.index] ||
        getRoleplaySnapshotHash(source.scenarios) !== payload.fingerprint) return unavailable();
    const archived = await prisma.roleplayLibraryArchive.findUnique({
      where: { fingerprint: payload.fingerprint }, select: { archivedAt: true },
    });
    if (archived?.archivedAt) return unavailable();
    const path = reusable.kind === 'private' ? source.scenarios[payload.index].baseAudioUrl : reusable.paths[payload.index];
    const audioUrl = await getAdminReviewUrl(path);
    if (!audioUrl) throw new Error();
    return privateRoleplayResponse({ success: true, data: { audioUrl } });
  } catch {
    // Neither storage paths nor signed links belong in logs or error responses.
    return privateRoleplayResponse({ success: false, error: 'No se pudo renovar el enlace de audio.' }, { status: 503 });
  }
}
