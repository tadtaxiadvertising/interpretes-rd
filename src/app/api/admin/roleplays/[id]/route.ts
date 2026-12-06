import { NextRequest } from 'next/server';
import { privateRoleplayResponse } from '@/lib/roleplay/private-response';
import { actorFromBearer } from '@/lib/api-auth';
import prisma from '@/lib/prisma';
import { validateAction } from '@/lib/auth/actions';
import { lockCandidateRoleplayRecipient } from '@/lib/roleplay/candidate-recipient-lock';

const db = prisma;

/**
 * Admin cancel action for a roleplay session.
 *
 * Cancelling is the documented escape hatch of the create-or-resume invariant
 * enforced by `POST /api/admin/roleplays`: a participant with a live or
 * already-evaluated session returns 409 there, and an explicit cancel (or an
 * admin-rejected candidate) frees the slot for a new attempt.
 *
 * Idempotent: cancelling an already CANCELLED session returns the same result.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await validateAction('admin');
    if ('error' in auth) return privateRoleplayResponse({ success: false, error: 'Forbidden' }, { status: 403 });
    // Edge verifies an explicit Supabase Bearer, but validateAction resolves
    // the browser cookie. Never allow those two credentials to authorize
    // different people when cancelling an existing participant's attempt.
    if (req.headers.has('authorization')) {
      const bearer = await actorFromBearer(req);
      if (!bearer || bearer.role !== 'admin' || bearer.userId !== auth.user.userId) {
        return privateRoleplayResponse({ success: false, error: 'Forbidden' }, { status: 403 });
      }
    }

    const { id } = await params;
    if (!id || !id.trim()) {
      return privateRoleplayResponse({ success: false, error: 'Missing session ID' }, { status: 400 });
    }

    const result = await db.$transaction(async tx => {
      // The first read only discovers the recipient. Never acquire a
      // candidate lock after taking a session-row lock.
      const initial = await tx.roleplaySession.findUnique({
        where: { id },
        select: { id: true, status: true, recruitmentCandidateId: true, interpreterId: true },
      });
      if (!initial) return { outcome: 'missing' as const };
      if (initial.recruitmentCandidateId !== null &&
          !await lockCandidateRoleplayRecipient(tx, initial.recruitmentCandidateId)) {
        return { outcome: 'conflict' as const };
      }
      // READ COMMITTED obtains fresh evidence after waiting for the recipient.
      const current = await tx.roleplaySession.findUnique({
        where: { id },
        select: { id: true, status: true, recruitmentCandidateId: true, interpreterId: true },
      });
      if (!current || current.recruitmentCandidateId !== initial.recruitmentCandidateId ||
          current.interpreterId !== initial.interpreterId) {
        return { outcome: 'conflict' as const };
      }
      if (current.status === 'CANCELLED') return { outcome: 'cancelled' as const };
      if (current.status === 'EXPIRED') return { outcome: 'expired' as const };
      if (current.status !== initial.status) return { outcome: 'conflict' as const };

      // Exact owner AND status CAS also protects against non-cooperating
      // writers between the fresh read and the UPDATE.
      const updated = await tx.roleplaySession.updateMany({
        where: { id, status: current.status, recruitmentCandidateId: current.recruitmentCandidateId,
          interpreterId: current.interpreterId },
        data: { status: 'CANCELLED' },
      });
      return { outcome: updated.count === 1 ? 'cancelled' as const : 'conflict' as const };
    }, { isolationLevel: 'ReadCommitted' });

    if (result.outcome === 'missing') {
      return privateRoleplayResponse({ success: false, error: 'Session not found' }, { status: 404 });
    }
    if (result.outcome === 'expired') {
      return privateRoleplayResponse(
        { success: false, error: 'Session has expired and cannot be cancelled' }, { status: 409 }
      );
    }
    if (result.outcome === 'conflict') {
      return privateRoleplayResponse(
        { success: false, error: 'Session changed during cancellation; reload and retry' }, { status: 409 }
      );
    }
    return privateRoleplayResponse({ success: true, data: { sessionId: id, status: 'CANCELLED' } });
  } catch (error: unknown) {
    // Database errors can contain connection strings, tokens or private paths.
    // Log a fixed classification rather than an exception message or object.
    console.error('Cancel Roleplay API Error:', error instanceof Error ? 'Error' : 'UnknownError');
    return privateRoleplayResponse({ success: false, error: 'Failed to cancel roleplay' }, { status: 500 });
  }
}
