'use server';

import prisma from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { ActionResult } from '@/lib/types';
import { validateAction } from '@/lib/auth/actions';
import { ApplicantSchema, ApplicantData, DOMINICAN_PROVINCES } from '@/lib/validators/recruitment';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  APPLICATION_REF_COOKIE,
  APPLICATION_REF_MAX_AGE_SEC,
  createApplicationRef,
  verifyApplicationRef,
} from '@/lib/recruitment/application-ref';
import { notifyCandidateMilestone } from '@/lib/notifications/notify-candidate';
import { notifyRecruitmentAdmins } from '@/lib/notifications/notify-recruitment';
import { advanceApplication } from '@/services/recruitment/transitions';
import {
  deriveFunnelStep as deriveCanonicalFunnelStep,
  FUNNEL_STEP_APPLICATION,
  isApplicationTerminal,
} from '@/services/recruitment/funnel';
import type { RecruitmentApplicationStatus } from '@/lib/prisma-types';
import { inviteCandidateAuthUser } from '@/lib/supabase/auth-users';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import { isProtectedAdminEmail, normalizeEmail } from '@/lib/admin-identity';
import { approvedIdentityEvidence, currentApprovedIdentityId, readVerifiedDocumentBytes } from '@/lib/recruitment/documents';
import { documentEvidenceMode } from '@/lib/recruitment/document-scan-evidence';
import { deleteCandidateWithoutRoleplayHistory } from '@/lib/recruitment/delete-candidate-without-roleplay-history';

const db = prisma;

type ActionCode = NonNullable<ActionResult['code']>;

/**
 * Maps an `advanceApplication` failure code onto the action-surface code
 * union. `INVALID_STATE` (a legal-code but not an action code) is reported as
 * `CONFLICT`: the request is well-formed but the application is not in a
 * state that allows it.
 */
function toActionCode(code: 'NOT_FOUND' | 'INVALID_STATE' | 'CONFLICT' | 'VALIDATION_ERROR'): ActionCode {
  return code === 'INVALID_STATE' ? 'CONFLICT' : code;
}

/**
 * Thrown when a side effect has already been written inside the `hireCandidate`
 * transaction and a later step fails. Returning a value from a `$transaction`
 * callback commits it, so failures after a real write must abort by throwing;
 * this carries the action-surface result out to the catch handler.
 */
class TransactionAborted extends Error {
  constructor(readonly result: ActionResult) {
    super(result.error);
    this.name = 'TransactionAborted';
  }
}

/**
 * Server-side source of truth for the funnel step. Never derived from a
 * client-supplied value: it is computed from the persisted application and
 * roleplay session state via the pure mapper in
 * `@/services/recruitment/funnel`.
 */
async function deriveFunnelStep(
  tx: Pick<Prisma.TransactionClient, 'roleplaySession'>,
  candidateId: number,
  applicationStatus: RecruitmentApplicationStatus
): Promise<number> {
  const session = await tx.roleplaySession.findFirst({
    where: { recruitmentCandidateId: candidateId },
    orderBy: { createdAt: 'desc' },
    select: { status: true },
  });

  return deriveCanonicalFunnelStep(applicationStatus, session?.status ?? null);
}

/**
 * Only fills fields that are empty on the stored record. Used when a
 * submission for an existing email does NOT present a valid ownership
 * reference, so a third party can never overwrite another applicant's PII.
 */
function fillEmptyOnly(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown>
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || value === null || value === '') continue;
    const current = existing[key];
    const isEmpty = current === undefined || current === null || current === '';
    if (isEmpty) merged[key] = value;
  }
  return merged;
}

function issueApplicationRef(
  cookieStore: Awaited<ReturnType<typeof cookies>>,
  candidateId: number,
  applicationId: string
): boolean {
  const value = createApplicationRef(candidateId, applicationId);
  if (!value) {
    console.warn(
      '[recruitment] AUTH_SECRET no está configurado: no se emitió la cookie de propiedad de la postulación.'
    );
    return false;
  }
  cookieStore.set(APPLICATION_REF_COOKIE, value, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: APPLICATION_REF_MAX_AGE_SEC,
  });
  return true;
}

/**
 * Proof of ownership for an application:
 * 1. the signed `rd_app_ref` cookie issued to the browser that created it, or
 * 2. an authenticated account whose normalized email matches the candidate
 *    (the same trust model `startCandidateRoleplay` already uses).
 *
 * Returns null when neither proof is available, which is the anonymous
 * third-party case.
 */
async function resolveOwnership(): Promise<{
  candidateId: number;
  applicationId: string | null;
  source: 'cookie' | 'account';
} | null> {
  const cookieStore = await cookies();
  const ref = verifyApplicationRef(cookieStore.get(APPLICATION_REF_COOKIE)?.value ?? null);
  if (ref) return { candidateId: ref.candidateId, applicationId: ref.applicationId, source: 'cookie' };

  let actorEmail: string | null = null;
  try {
    const auth = await validateAction();
    if (auth && typeof auth === 'object' && 'user' in auth) {
      actorEmail = auth.user.email?.toLowerCase().trim() || null;
    }
  } catch {
    actorEmail = null;
  }
  if (!actorEmail) return null;

  const candidate = await db.recruitmentCandidate.findUnique({
    where: { email: actorEmail },
    select: { id: true, applications: { select: { id: true }, take: 1 } },
  });
  if (!candidate) return null;
  return { candidateId: candidate.id, applicationId: candidate.applications[0]?.id ?? null, source: 'account' };
}

type CandidateAccountAccess = 'invited' | 'existing' | 'manual';

type CandidateAccountLookup = Pick<Prisma.TransactionClient, 'userProfile' | 'rbacUser' | 'interpreter'>;

/** A public application is not authority to modify an operational account.
 * Check case-insensitive collisions; do not disclose account details.
 */
async function inspectCandidateAccount(email: string, client: CandidateAccountLookup = db) {
  if (!email || email !== normalizeEmail(email) || isProtectedAdminEmail(email)) {
    return { allowed: false as const };
  }
  const [profiles, rbac, interpreter] = await Promise.all([
    client.userProfile.findMany({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, email: true, role: true, interpreterId: true, onboardingComplete: true },
      take: 2,
    }),
    client.rbacUser.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    }),
    client.interpreter.findFirst({
      where: { emailCorporativo: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    }),
  ]);
  const profile = profiles[0];
  if (rbac || interpreter || profiles.length > 1 ||
      (profile && (profile.email !== email || profile.role !== 'candidate' ||
        profile.interpreterId !== null || profile.onboardingComplete))) {
    return { allowed: false as const };
  }
  return { allowed: true as const, profile };
}

async function provisionCandidateAccess(params: {
  email: string;
  name: string;
}): Promise<CandidateAccountAccess> {
  try {
    const before = await inspectCandidateAccount(params.email);
    if (!before.allowed) return 'manual';
    // Existing candidate profiles are read-only, even with a valid public
    // application cookie. Never refresh the display name or role here.
    if (before.profile) return 'existing';

    const configuredOrigin =
      process.env.NEXT_PUBLIC_SITE_URL ||
      process.env.FRONTEND_ORIGIN ||
      process.env.NEXTAUTH_URL ||
      'https://interpretes.rd.ibusiness.com.do';
    const redirectTo = new URL('/auth/callback?next=%2Fcandidate', configuredOrigin).toString();
    const { user, invited } = await inviteCandidateAuthUser({
      email: params.email,
      displayName: params.name,
      redirectTo,
    });
    if (!user.id || normalizeEmail(user.email) !== params.email) return 'manual';

    // Provider call is outside the transaction. Re-check collisions before
    // creating a profile and never upsert over an existing authenticated ID.
    return await db.$transaction(async (tx) => {
      const after = await inspectCandidateAccount(params.email, tx);
      if (!after.allowed) return 'manual';
      const byId = await tx.userProfile.findUnique({
        where: { id: user.id },
        select: { id: true, email: true, role: true, interpreterId: true, onboardingComplete: true },
      });
      if (after.profile || byId) {
        return after.profile?.id === user.id && byId?.id === user.id &&
          byId.email === params.email && byId.role === 'candidate' &&
          byId.interpreterId === null && !byId.onboardingComplete ? 'existing' : 'manual';
      }
      // An already-existing provider identity without a compatible profile
      // requires reconciliation; only a newly invited identity is created.
      if (!invited) return 'manual';
      await tx.userProfile.create({
        data: {
          id: user.id,
          email: params.email,
          displayName: params.name,
          role: 'candidate',
          interpreterId: null,
        },
      });
      return 'invited';
    }, { isolationLevel: 'Serializable' });
  } catch (error) {
    // The saved application remains available for manual recovery.
    console.warn('[recruitment] Candidate account provisioning deferred:', safeServerErrorCategory(error));
    return 'manual';
  }
}

type SubmitOutcome = {
  candidateId: number;
  applicationId: string;
  created: boolean;
  applicationCreated: boolean;
  owned: boolean;
  funnelStep: number;
};

/**
 * ACTION: Submit Application (Public - no auth required)
 *
 * Idempotent create-or-resume keyed on the candidate email (unique).
 *
 * Ownership rules:
 * - New applicant -> record is created and the browser receives the signed
 *   `rd_app_ref` ownership cookie.
 * - Existing applicant presenting a valid ownership cookie -> full resume
 *   (profile refreshed) and the cookie is re-issued.
 * - Existing applicant WITHOUT the cookie -> only empty fields are filled;
 *   existing PII is never overwritten, and internal ids are not returned.
 */
export async function submitApplicationAction(data: ApplicantData) {
  try {
    // 1. Strict Zod validation (also normalizes email to lowercase)
    const parsed = ApplicantSchema.parse(data);
    const email = parsed.email;

    const notas = JSON.stringify({
      efsetLink: parsed.efsetLink,
      ...(parsed.cvUrl ? { cvUrl: parsed.cvUrl } : {}),
    });

    const profileData = {
      name: parsed.name,
      telefono: parsed.phone,
      pais: parsed.country,
      englishLevel: parsed.englishLevel,
      speedtestMbps: parsed.speedtestMbps,
      notas,
    } satisfies Record<string, unknown>;

    const cookieStore = await cookies();
    const ownership = await resolveOwnership();

    // 2. Create-or-resume in a serializable transaction. Retry only
    //    known rolled-back conflicts, including concurrent first submissions.
    const runSubmit = (): Promise<SubmitOutcome> =>
      db.$transaction(async (tx) => {
        // Reject collisions before creating an application that could affect
        // recruitment-based role resolution for an existing account.
        const account = await inspectCandidateAccount(email, tx);
        if (!account.allowed) throw new Error('RECRUITMENT_ACCOUNT_REVIEW_REQUIRED');
        const existing = await tx.recruitmentCandidate.findUnique({
          where: { email },
          select: {
            id: true,
            name: true,
            telefono: true,
            pais: true,
            englishLevel: true,
            speedtestMbps: true,
            notas: true,
            applications: { select: { id: true, status: true }, take: 1 },
          },
        });

        if (existing) {
          const owned = ownership !== null && ownership.candidateId === existing.id;
          const dataToUpdate = owned ? profileData : fillEmptyOnly(profileData, existing);
          if (Object.keys(dataToUpdate).length > 0) {
            await tx.recruitmentCandidate.update({
              where: { id: existing.id },
              data: dataToUpdate,
            });
          }

          let application = existing.applications[0];
          const applicationCreated = !application;
          if (application) {
            await tx.recruitmentApplication.update({
              where: { id: application.id },
              data: { lastActivityAt: new Date() },
            });
          } else {
            application = await tx.recruitmentApplication.create({
              data: {
                candidateId: existing.id,
                status: 'APPLIED',
                currentStep: 'APPLICATION',
                lastActivityAt: new Date(),
              },
              select: { id: true, status: true },
            });
            await tx.recruitmentEvent.create({
              data: {
                applicationId: application.id,
                eventType: 'APPLICATION_CREATED',
                toStatus: 'APPLIED',
                actorType: 'candidate',
                actorId: email,
                metadata: { source: 'Web Portal', resumed: true },
              },
            });
          }

          // Candidate records remain in recruitment only. The operational
          // Interpreter row is created atomically after final hiring approval.

          const funnelStep = await deriveFunnelStep(tx, existing.id, application.status);
          return {
            candidateId: existing.id,
            applicationId: application.id,
            created: false,
            applicationCreated,
            owned,
            funnelStep,
          };
        }

        const created = await tx.recruitmentCandidate.create({
          data: {
            ...profileData,
            email,
            fuente: 'Web Portal',
          },
          select: { id: true },
        });
        const application = await tx.recruitmentApplication.create({
          data: {
            candidateId: created.id,
            status: 'APPLIED',
            currentStep: 'APPLICATION',
            lastActivityAt: new Date(),
          },
          select: { id: true, status: true },
        });
        await tx.recruitmentEvent.create({
          data: {
            applicationId: application.id,
            eventType: 'APPLICATION_CREATED',
            toStatus: 'APPLIED',
            actorType: 'candidate',
            actorId: email,
            metadata: { source: 'Web Portal' },
          },
        });

        // Do not create an operational Interpreter row during recruitment.
        // Roleplay and all hiring stages are linked to RecruitmentCandidate.

        const funnelStep = await deriveFunnelStep(tx, created.id, application.status);
        return {
          candidateId: created.id,
          applicationId: application.id,
          created: true,
          applicationCreated: true,
          owned: true,
          funnelStep,
        };
      }, { isolationLevel: 'Serializable' });

    // A serializable write conflict (P2034) can replace the unique
    // violation (P2002) observed under the former isolation level.
    // Each attempt re-runs the account guard and reads fresh state.
    // Keep notifications, cookies and provider calls outside the retry loop.
    const submitWithRetry = async (): Promise<SubmitOutcome> => {
      const maxAttempts = 3;
      for (let attempt = 1; ; attempt++) {
        try {
          return await runSubmit();
        } catch (error) {
          const retryable = error && typeof error === 'object' && 'code' in error &&
            (error.code === 'P2002' || error.code === 'P2034');
          if (!retryable || attempt >= maxAttempts) throw error;
        }
      }
    };
    const outcome = await submitWithRetry();

    if (outcome.applicationCreated) {
      await notifyRecruitmentAdmins({ kind: 'application-created', applicationId: outcome.applicationId });
    }

    // The browser that owns the application keeps (or receives) the reference.
    if (outcome.owned) {
      issueApplicationRef(cookieStore, outcome.candidateId, outcome.applicationId);
    }

    // The first application submission provisions a restricted candidate
    // identity and sends an invitation link. Never invite for an unverified
    // third-party attempt to resume someone else's existing email.
    const accountAccess = outcome.owned
      ? await provisionCandidateAccess({
          email,
          name: parsed.name,
        })
      : undefined;

    if (outcome.applicationCreated && outcome.owned && accountAccess !== 'manual') {
      await notifyCandidateMilestone({ applicationId: outcome.applicationId, status: 'APPLIED', version: 0 });
    }

    revalidatePath('/recruitment');

    const response: {
      success: true;
      alreadyApplied: boolean;
      funnelStep: number;
      candidateId?: number;
      applicationId?: string;
      accountAccess?: CandidateAccountAccess;
    } = {
      success: true,
      alreadyApplied: !outcome.created,
      funnelStep: outcome.funnelStep,
    };
    if (outcome.owned) {
      response.candidateId = outcome.candidateId;
      response.applicationId = outcome.applicationId;
      response.accountAccess = accountAccess;
    }
    return response;
  } catch (error) {
    console.error('[Recruitment Action Error]:', safeServerErrorCategory(error));
    // Never expose database/provider details to anonymous applicants.
    return {
      success: false,
      error: 'No pudimos procesar tu postulación. Verifica tus datos e inténtalo de nuevo.',
    };
  }
}

/**
 * ACTION: Restore the applicant's funnel state (public, cookie-scoped).
 *
 * Returns PII (name/email) only when the request presents the signed
 * ownership reference of that application.
 */
export async function getMyApplicationAction() {
  try {
    const ownership = await resolveOwnership();
    if (!ownership || !ownership.applicationId) {
      return {
        success: true as const,
        data: { found: false as const, funnelStep: FUNNEL_STEP_APPLICATION },
      };
    }

    const candidate = await db.recruitmentCandidate.findUnique({
      where: { id: ownership.candidateId },
      select: {
        id: true,
        name: true,
        email: true,
        applications: { select: { id: true, status: true, currentStep: true }, take: 1 },
      },
    });
    const application = candidate?.applications[0];
    if (!candidate || !application || application.id !== ownership.applicationId) {
      return {
        success: true as const,
        data: { found: false as const, funnelStep: FUNNEL_STEP_APPLICATION },
      };
    }

    const funnelStep = await deriveFunnelStep(db, candidate.id, application.status);
    // A public application reference can restore the funnel, but it is not
    // sufficient authorization to read or upload private documents.
    let canUploadCv = false;
    if (!isApplicationTerminal(application.status)) {
      try {
        const auth = await validateAction('candidate');
        canUploadCv = 'user' in auth && auth.user.role === 'candidate' &&
          auth.user.candidateId === candidate.id;
      } catch { /* Document access stays unavailable; restore remains usable. */ }
    }
    return {
      success: true as const,
      data: {
        found: true as const,
        name: candidate.name,
        email: candidate.email,
        applicationStatus: application.status,
        terminal: isApplicationTerminal(application.status),
        canUploadCv,
        funnelStep,
      },
    };
  } catch (error) {
    console.error('[Get My Application Error]:', error);
    return { success: false as const, error: 'No pudimos recuperar tu postulación.' };
  }
}

/**
 * ACTION: Acknowledge the induction step (ownership-cookie scoped).
 *
 * Advancing 2 -> 3 is validated on the server: the request must prove
 * ownership of an existing application. The transition is idempotent.
 */
export async function acknowledgeInductionAction() {
  try {
    const ownership = await resolveOwnership();
    if (!ownership) {
      return { success: false as const, error: 'Postulación no verificada', code: 'UNAUTHORIZED' as const };
    }
    if (!ownership.applicationId) {
      return { success: false as const, error: 'Postulación no encontrada', code: 'NOT_FOUND' as const };
    }

    const result = await db.$transaction(async (tx) => {
      const application = await tx.recruitmentApplication.findUnique({
        where: { id: ownership.applicationId as string },
        select: { id: true, candidateId: true, status: true, currentStep: true },
      });
      if (!application || application.candidateId !== ownership.candidateId) {
        return { ok: false as const, error: 'Postulación no encontrada', code: 'NOT_FOUND' as const };
      }

      // Already at (or past) the roleplay step: idempotent success.
      const advancedStatuses = ['ROLEPLAY_PENDING', 'ROLEPLAY_IN_PROGRESS'];
      if (advancedStatuses.includes(application.status) || application.currentStep !== 'APPLICATION') {
        return { ok: true as const };
      }

      const advanced = await advanceApplication({
        db: tx,
        applicationId: application.id,
        toStatus: 'ROLEPLAY_PENDING',
        toStep: 'ROLEPLAY',
        actorType: 'candidate',
        actorId: String(ownership.candidateId),
        eventType: 'INDUCTION_COMPLETED',
      });
      if (!advanced.success) {
        return {
          ok: false as const,
          error: advanced.error,
          code: toActionCode(advanced.code),
        };
      }
      return { ok: true as const };
    });

    if (!result.ok) {
      return { success: false as const, error: result.error, code: result.code };
    }
    revalidatePath('/recruitment');
    return { success: true as const };
  } catch (error) {
    console.error('[Acknowledge Induction Error]:', error);
    return { success: false as const, error: 'No pudimos registrar tu avance.' };
  }
}

const UpdateRecruitmentCandidateSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  telefono: z.string().trim().max(25).nullable(),
  pais: z.string().trim().max(80).nullable(),
  englishLevel: z.enum(['B1', 'B2', 'C1', 'C2']).nullable(),
  speedtestMbps: z.number().int().min(1).max(10000).nullable(),
  efsetLink: z.string().trim().url().refine((value) => new URL(value).protocol === 'https:').or(z.literal('')).optional(),
  cvUrl: z.string().trim().url().refine((value) => new URL(value).protocol === 'https:').or(z.literal('')).optional(),
});

/** Update candidate profile details without bypassing the application state machine. */
export async function updateRecruitmentCandidateAction(input: unknown): Promise<ActionResult> {
  const auth = await validateAction('admin');
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };

  const parsed = UpdateRecruitmentCandidateSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? 'Invalid candidate details', code: 'BAD_REQUEST' };
  }

  try {
    const { id, efsetLink, cvUrl, ...profile } = parsed.data;
    const existing = await db.recruitmentCandidate.findUnique({
      where: { id },
      select: { id: true, notas: true },
    });
    if (!existing) return { success: false, error: 'Candidate not found', code: 'NOT_FOUND' };

    let storedNotes: Record<string, unknown> = {};
    if (existing.notas) {
      try {
        const decoded: unknown = JSON.parse(existing.notas);
        if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
          storedNotes = decoded as Record<string, unknown>;
        } else {
          storedNotes.legacyNotes = existing.notas;
        }
      } catch {
        storedNotes.legacyNotes = existing.notas;
      }
    }

    const nextNotes = { ...storedNotes };
    if (efsetLink !== undefined) {
      if (efsetLink) nextNotes.efsetLink = efsetLink;
      else delete nextNotes.efsetLink;
    }
    if (cvUrl !== undefined) {
      if (cvUrl) nextNotes.cvUrl = cvUrl;
      else delete nextNotes.cvUrl;
    }

    await db.recruitmentCandidate.update({
      where: { id },
      data: { ...profile, notas: JSON.stringify(nextNotes) },
      select: { id: true },
    });
    revalidatePath('/recruitment');
    return { success: true };
  } catch (error) {
    const isPrismaError = error && typeof error === 'object' && 'code' in error;
    if (isPrismaError && error.code === 'P2002') {
      return { success: false, error: 'Ese correo ya está asociado a otro candidato.', code: 'CONFLICT' };
    }
    console.error('[recruitment] Failed to update candidate:', error);
    return { success: false, error: 'No se pudieron guardar los cambios del candidato.', code: 'INTERNAL_ERROR' };
  }
}

/**
 * ACTION: Delete Candidate (admin).
 * Preserve linked roleplay evidence and legacy QA scores. Both deletion
 * surfaces share the same candidate transaction boundary.
 */
export async function deleteCandidate(id: number): Promise<ActionResult> {
  const auth = await validateAction('admin');
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };

  try {
    const result=await deleteCandidateWithoutRoleplayHistory(db,id);
    if(result.outcome==='invalid') return {success:false,error:'Invalid candidate id',code:'BAD_REQUEST'};
    if(result.outcome==='missing') return {success:false,error:'Candidate not found',code:'NOT_FOUND'};
    if(result.outcome==='protected') return {success:false,error:'No se puede eliminar un candidato con historial de roleplay.',code:'CONFLICT'};
    if(result.outcome!=='deleted') return {success:false,error:'El expediente cambió durante la operación. Inténtalo nuevamente.',code:'CONFLICT'};
    revalidatePath('/recruitment');
    return { success: true };
  } catch (error) {
    console.error('Error in deleteCandidate action:', safeServerErrorCategory(error));
    return {success:false,error:'Failed to delete candidate',code:'INTERNAL_ERROR'};
  }
}

/**
 * ACTION: Mark an application as ready for activation (admin).
 *
 * This is the explicit bridge between "recruitment checks complete" and
 * `hireCandidate`, which only accepts READY_FOR_ACTIVATION / HIRING.
 */
export async function markApplicationReadyAction(candidateId: number): Promise<ActionResult> {
  const auth = await validateAction('admin');
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };
  if (!Number.isSafeInteger(candidateId) || candidateId < 1) {
    return { success: false, error: 'Invalid candidate id', code: 'BAD_REQUEST' };
  }

  try {
    const result = await db.$transaction(async (tx) => {
      const candidate = await tx.recruitmentCandidate.findUnique({
        where: { id: candidateId },
        include: { applications: { take: 1 } },
      });
      if (!candidate) {
        return { ok: false as const, error: 'Candidate not found', code: 'NOT_FOUND' as const };
      }
      const application = candidate.applications[0];
      if (!application) {
        return {
          ok: false as const,
          error: 'Candidate has no tracked recruitment application',
          code: 'CONFLICT' as const,
        };
      }
      if (application.status === 'HIRED') {
        return { ok: false as const, error: 'Application already hired', code: 'CONFLICT' as const };
      }
      if (['REJECTED', 'WITHDRAWN', 'EXPIRED'].includes(application.status)) {
        return {
          ok: false as const,
          error: 'Cannot mark a closed application as ready for activation',
          code: 'CONFLICT' as const,
        };
      }
      if (application.status === 'READY_FOR_ACTIVATION' || application.status === 'HIRING') {
        return { ok: true as const, changed: false };
      }

      const advanced = await advanceApplication({
        db: tx,
        applicationId: application.id,
        toStatus: 'READY_FOR_ACTIVATION',
        toStep: 'READY_FOR_ACTIVATION',
        actorType: 'admin',
        actorId: auth.user.userId,
        eventType: 'READY_FOR_ACTIVATION',
        metadata: { candidateId: candidate.id },
      });
      if (!advanced.success) {
        return {
          ok: false as const,
          error: advanced.error,
          code: toActionCode(advanced.code),
        };
      }
      return { ok: true as const, changed: true };
    });

    if (!result.ok) {
      return { success: false, error: result.error, code: result.code };
    }
    revalidatePath('/recruitment');
    return { success: true };
  } catch (error) {
    console.error('Error in markApplicationReadyAction:', error);
    return {
      success: false,
      error: 'No se pudo marcar la postulación como lista para contratación.',
      code: 'INTERNAL_ERROR',
    };
  }
}

/**
 * ACTION: Hire Candidate (Convert to Interpreter)
 */
export async function hireCandidate(id: number): Promise<ActionResult> {
  const auth = await validateAction('admin');
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };
  if (auth.user.role !== 'admin') return { success: false, error: 'Access denied: insufficient permissions', code: 'UNAUTHORIZED' };
  if (!Number.isSafeInteger(id) || id < 1) {
    return { success: false, error: 'Invalid candidate id', code: 'BAD_REQUEST' };
  }

  try {
    const mode = documentEvidenceMode();
    // Required mode verifies bytes before entering the write transaction.
    // Already-hired retries remain read-only and do not need another scan.
    let verified: { applicationId: string; evidence: NonNullable<Awaited<ReturnType<typeof approvedIdentityEvidence>>> } | null = null;
    if (mode === 'required') {
      const application = await db.recruitmentApplication.findUnique({
        where: { candidateId: id }, select: { id: true, status: true },
      });
      if (application && (application.status === 'READY_FOR_ACTIVATION' || application.status === 'HIRING')) {
        const identityId = await currentApprovedIdentityId(application.id);
        const evidence = identityId ? await approvedIdentityEvidence(application.id, identityId) : null;
        if (!evidence || !(await readVerifiedDocumentBytes(evidence.storagePath, evidence.size, evidence.digest))) {
          return { success: false, error: 'No se pudo verificar la seguridad de la identificación vigente. Revisa el expediente.', code: 'BAD_REQUEST' };
        }
        verified = { applicationId: application.id, evidence };
      }
    }
    const result = await db.$transaction(async (tx) => {
      const candidate = await tx.recruitmentCandidate.findUnique({
        where: { id },
        include: { applications: true },
      });
      if (!candidate) return { ok: false as const, error: 'Candidate not found', code: 'NOT_FOUND' as const };
      const application = candidate.applications[0];
      if (!application) {
        return { ok: false as const, error: 'Candidate has no tracked recruitment application', code: 'CONFLICT' as const };
      }
      if (application.status === 'HIRED' && application.hiredInterpreterId) {
        return { ok: true as const, interpreterId: application.hiredInterpreterId };
      }
      if (application.status !== 'READY_FOR_ACTIVATION' && application.status !== 'HIRING') {
        return {
          ok: false as const,
          error: 'Complete recruitment checks and mark the application ready for activation before hiring.',
          code: 'CONFLICT' as const,
        };
      }

      if (mode === 'invalid') {
        return { ok: false as const, error: 'La revisión de seguridad no está disponible.', code: 'SERVICE_UNAVAILABLE' as const };
      }
      const identityId = await currentApprovedIdentityId(application.id, tx);
      if (!identityId) {
        return { ok: false as const, error: 'La identificación vigente debe estar aprobada antes de contratar.', code: 'BAD_REQUEST' as const };
      }
      if (mode === 'required') {
        if (!verified || verified.applicationId !== application.id || verified.evidence.id !== identityId) {
          return { ok: false as const, error: 'La identificación cambió durante la contratación. Revisa el expediente.', code: 'CONFLICT' as const };
        }
        const current = await approvedIdentityEvidence(application.id, identityId, tx);
        if (!current || current.digest !== verified.evidence.digest || current.storagePath !== verified.evidence.storagePath ||
            current.size !== verified.evidence.size || current.mimeType !== verified.evidence.mimeType) {
          return { ok: false as const, error: 'La evidencia de identificación cambió durante la contratación.', code: 'CONFLICT' as const };
        }
      }

      const rateConfig = await tx.systemConfig.findUnique({
        where: { key: 'DEFAULT_INTERPRETER_TARIFF_PER_MINUTE' },
        select: { value: true },
      });
      const tariff = rateConfig ? Number(rateConfig.value) : NaN;
      if (!Number.isFinite(tariff) || tariff < 0) {
        return { ok: false as const, error: 'Configure DEFAULT_INTERPRETER_TARIFF_PER_MINUTE in system_configs before hiring.', code: 'SERVICE_UNAVAILABLE' as const };
      }

      // Email is a discovery key only. Never overwrite an unrelated
      // operational identity or promote an ambiguous/privileged account.
      const email = normalizeEmail(candidate.email);
      const bindingConflict = {
        ok: false as const, code: 'CONFLICT' as const,
        error: 'La vinculación de cuenta requiere revisión administrativa antes de contratar.',
      };
      if (!email || email !== candidate.email || isProtectedAdminEmail(email) ||
          application.hiredInterpreterId !== null) return bindingConflict;
      const profiles = await tx.userProfile.findMany({
        where: { email: { equals: email, mode: 'insensitive' } },
        select: { id: true, email: true, role: true, interpreterId: true, onboardingComplete: true },
        take: 2,
      });
      if (profiles.length !== 1) return bindingConflict;
      const profile = profiles[0];
      if (profile.email !== email || profile.role !== 'candidate' || profile.onboardingComplete) return bindingConflict;
      const privilegedRbac = await tx.rbacUser.findFirst({
        where: { email: { equals: email, mode: 'insensitive' }, role: { in: ['ADMIN', 'HOLDER'] } },
        select: { id: true },
      });
      if (privilegedRbac) return bindingConflict;
      const externalId = `recruitment-candidate-${candidate.id}`;
      const existingMatches = await tx.interpreter.findMany({
        where: { OR: [{ emailCorporativo: { equals: email, mode: 'insensitive' } }, { externalId }] },
        select: { id: true, externalId: true, emailCorporativo: true, status: true, documentosCompleto: true,
          userProfile: { select: { id: true } }, hiredRecruitmentApplication: { select: { id: true } } },
        take: 2,
      });
      if (existingMatches.length > 1) return bindingConflict;
      const existing = existingMatches[0];
      if (existing && (existing.externalId !== externalId || existing.emailCorporativo !== email ||
          existing.status !== 'Inactivo' || existing.documentosCompleto !== false ||
          existing.hiredRecruitmentApplication || (existing.userProfile && existing.userProfile.id !== profile.id))) {
        return bindingConflict;
      }
      if (profile.interpreterId !== null && profile.interpreterId !== existing?.id) return bindingConflict;

      // The recruitment location field retains its legacy name, but new
      // applications store a Dominican province there. Do not copy a province
      // into the operational Interpreter country column.
      const province = DOMINICAN_PROVINCES.find((value) => value === candidate.pais);
      const interpreterCountry = province ? 'República Dominicana' : candidate.pais;
      const provinceMetadata = province ? { province } : {};

      let interpreterId: number;
      if (existing) {
        await tx.interpreter.update({
          where: { id: existing.id },
          data: {
            name: candidate.name,
            status: 'Activo',
            telefono: candidate.telefono,
            pais: interpreterCountry,
            tariffPerMinute: tariff,
            documentosCompleto: true,
            notas: JSON.stringify({
              recruitmentCandidateId: candidate.id,
              ...provinceMetadata,
              englishLevel: candidate.englishLevel,
              speedtestMbps: candidate.speedtestMbps,
              source: 'recruitment',
              hiredAt: new Date().toISOString(),
            }),
          },
        });
        interpreterId = existing.id;
      } else {
        const created = await tx.interpreter.create({
          data: {
            externalId,
            name: candidate.name,
            status: 'Activo',
            emailCorporativo: candidate.email,
            telefono: candidate.telefono,
            pais: interpreterCountry,
            tariffPerMinute: tariff,
            documentosCompleto: true,
            notas: JSON.stringify({
              recruitmentCandidateId: candidate.id,
              ...provinceMetadata,
              englishLevel: candidate.englishLevel,
              speedtestMbps: candidate.speedtestMbps,
              source: 'recruitment',
            }),
          },
          select: { id: true },
        });
        interpreterId = created.id;
      }

      const interpreter = { id: interpreterId };

      // Promote the same authenticated identity only after the recruitment
      // transaction has created/reused its operational interpreter record.
      const promoted = await tx.userProfile.updateMany({
        where: { id: profile.id, email, role: 'candidate', interpreterId: profile.interpreterId, onboardingComplete: false },
        data: { role: 'interpreter', interpreterId: interpreter.id },
      });
      if (promoted.count !== 1) {
        throw new TransactionAborted({ success: false, error: 'La vinculación de cuenta cambió durante la contratación.', code: 'CONFLICT' });
      }

      const advanced = await advanceApplication({
        db: tx,
        applicationId: application.id,
        toStatus: 'HIRED',
        toStep: 'HIRING',
        actorType: 'admin',
        actorId: auth.user.userId,
        eventType: 'HIRED',
        fromStatuses: ['READY_FOR_ACTIVATION', 'HIRING'],
        metadata: { interpreterId: interpreter.id, candidateId: candidate.id },
      });
      if (!advanced.success) {
        throw new TransactionAborted({
          success: false,
          error: advanced.error,
          code: toActionCode(advanced.code),
        });
      }

      await tx.recruitmentApplication.update({
        where: { id: application.id },
        data: {
          hiredInterpreterId: interpreter.id,
          completedAt: new Date(),
          lastActorId: auth.user.userId,
        },
      });
      await tx.recruitmentCandidate.update({
        where: { id: candidate.id },
        data: { fechaInicio: new Date() },
      });
      return { ok: true as const, interpreterId: interpreter.id };
    }, { isolationLevel: 'Serializable' });

    if (!result.ok) {
      return { success: false, error: result.error, code: result.code };
    }
    revalidatePath('/recruitment');
    revalidatePath('/dashboard');
    revalidatePath('/interpreters');
    return { success: true };
  } catch (error) {
    if (error instanceof TransactionAborted) {
      return error.result;
    }
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2034') {
      return { success: false, error: 'El expediente cambió durante la contratación. Actualiza la página e inténtalo de nuevo.', code: 'CONFLICT' };
    }
    console.error('Error in hireCandidate action:', safeServerErrorCategory(error));
    return {
      success: false,
      error: 'No se pudo completar la contratación. Revisa la configuración y los registros del servidor.',
      code: 'INTERNAL_ERROR',
    };
  }
}
