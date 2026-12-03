import { privateRoleplayResponse } from '@/lib/roleplay/private-response';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import prisma from '@/lib/prisma';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { blockingAssignmentStatuses, bulkCandidateEligibilityScope, candidateAssignmentBatchScope, interpreterAssignmentBatchScope } from '@/lib/roleplay-assignment-ownership';
import { isCustomRoleplayRecipientType, parseCustomRoleplayRecipientIds, summarizeCustomRoleplayRecipients } from '@/lib/roleplay/custom-recipient-selection';

/**
 * Advisory, read-only preview for a mass assignment. POST remains the
 * authoritative gate: counts can change between preview and submission.
 */
export async function GET(req: Request) {
  try {
    const auth = await validateAction('admin');
    if ('error' in auth) {
      return privateRoleplayResponse(
        { success: false, error: auth.error },
        { status: 403, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    // Edge verifies an explicit Bearer independently of the browser cookie.
    // Reject identity confusion before querying interpreter assignments.
    if (req.headers.has('authorization')) {
      const bearer = await actorFromBearer(req);
      if (!bearer || bearer.role !== 'admin' || bearer.userId !== auth.user.userId) {
        return privateRoleplayResponse({ success: false, error: 'Forbidden' }, { status: 403 });
      }
    }

    const params = new URL(req.url).searchParams;
    const types = params.getAll('participantType');
    const type = params.get('participantType');
    const rawIds = params.getAll('participantId');
    if (types.length > 1 || (!isCustomRoleplayRecipientType(type) && rawIds.length > 0)) {
      return privateRoleplayResponse({success:false,error:'Selección de destinatarios inválida.'},{status:400});
    }
    if (isCustomRoleplayRecipientType(type)) {
      const requested = parseCustomRoleplayRecipientIds(rawIds);
      if (!requested) return privateRoleplayResponse({success:false,error:'Selecciona entre 1 y 50 destinatarios distintos y válidos.'},{status:400});
      const candidate = type === 'selected-candidates';
      const active = candidate
        ? await prisma.recruitmentCandidate.findMany({where:{...bulkCandidateEligibilityScope(),id:{in:requested}},select:{id:true},orderBy:{id:'asc'}})
        : await prisma.interpreter.findMany({where:{status:'Activo',id:{in:requested}},select:{id:true},orderBy:{id:'asc'}});
      // Defense in depth: do not query sessions outside the explicit selection.
      const activeIds = active.map(item=>item.id).filter(id=>requested.includes(id));
      const blocked = !activeIds.length ? [] : candidate
        ? (await prisma.roleplaySession.findMany({where:{...candidateAssignmentBatchScope(activeIds),status:{in:blockingAssignmentStatuses(true)}},select:{recruitmentCandidateId:true}})).map(row=>row.recruitmentCandidateId)
        : (await prisma.roleplaySession.findMany({where:{...interpreterAssignmentBatchScope(activeIds),status:{in:blockingAssignmentStatuses(true)}},select:{interpreterId:true}})).map(row=>row.interpreterId);
      return privateRoleplayResponse({success:true,data:summarizeCustomRoleplayRecipients(requested,activeIds,blocked)},{headers:{'Cache-Control':'private, no-store'}});
    }
    if (type !== null && type !== 'all-active-interpreters' && type !== 'all-candidates') {
      return privateRoleplayResponse({ success: false, error: 'Tipo de asignación inválido.' }, { status: 400 });
    }
    if (type === 'all-candidates') {
      const candidates = await prisma.recruitmentCandidate.findMany({
        where: bulkCandidateEligibilityScope(), select: { id: true }, orderBy: { id: 'asc' },
      });
      const existing = candidates.length ? await prisma.roleplaySession.findMany({
        where: { ...candidateAssignmentBatchScope(candidates.map(({ id }) => id)), status: { in: blockingAssignmentStatuses(true) } },
        select: { recruitmentCandidateId: true },
      }) : [];
      const blockedIds = new Set(existing.map(row => row.recruitmentCandidateId));
      const skippedCount = candidates.filter(({ id }) => blockedIds.has(id)).length;
      return privateRoleplayResponse({ success: true, data: {
        activeCount: candidates.length, eligibleCount: candidates.length - skippedCount, skippedCount,
      } }, { headers: { 'Cache-Control': 'private, no-store' } });
    }

    const interpreters = await prisma.interpreter.findMany({
      where: { status: 'Activo' },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    if (interpreters.length === 0) {
      return privateRoleplayResponse(
        { success: true, data: { activeCount: 0, eligibleCount: 0, skippedCount: 0 } },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    const existing = await prisma.roleplaySession.findMany({
      where: {
        ...interpreterAssignmentBatchScope(interpreters.map((interpreter) => interpreter.id)),
        status: { in: blockingAssignmentStatuses(true) },
      },
      select: { interpreterId: true },
    });
    const blockedIds = new Set(
      existing.map((session) => session.interpreterId).filter((id): id is number => id !== null),
    );
    const skippedCount = interpreters.filter((interpreter) => blockedIds.has(interpreter.id)).length;

    return privateRoleplayResponse(
      {
        success: true,
        data: {
          activeCount: interpreters.length,
          eligibleCount: interpreters.length - skippedCount,
          skippedCount,
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    console.error('Get Roleplay Eligibility Error:', safeServerErrorCategory(error));
    return privateRoleplayResponse(
      { success: false, error: 'No fue posible calcular la elegibilidad de los destinatarios.' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
}
