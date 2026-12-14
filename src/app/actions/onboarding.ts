'use server';

import prisma from '@/lib/prisma';
import type { Prisma } from '@prisma/client';
import type { ActionResult } from '@/lib/types';
import { revalidateInterpreterProfileRecords } from '@/lib/cache/revalidate-interpreter';
import { validateAction } from '@/lib/auth/actions';
import { z } from 'zod';
import { headers } from 'next/headers';
import { hasCurrentLegalAcceptance, recordCurrentLegalAcceptance } from '@/app/actions/legal-agreements';
import { currentApprovedIdentityId, findOwnedApplicationId, hasApprovedIdentityDocument, readVerifiedDocumentBytes } from '@/lib/recruitment/documents';
import { documentEvidenceMode, matchingDocumentDigest, DOCUMENT_EVIDENCE_SELECT, documentEvidenceWhere } from '@/lib/recruitment/document-scan-evidence';

const db = prisma;

/** Read only metadata scoped to the already authorized application and its
 * approved identity. This helper never contacts Storage.
 */
async function approvedIdentityEvidence(
  applicationId: string,
  documentId: string,
  client: Pick<Prisma.TransactionClient, 'recruitmentDocument' | 'recruitmentEvent'> = db,
) {
  const document = await client.recruitmentDocument.findFirst({
    where: { id: documentId, applicationId, type: 'IDENTITY', status: 'APPROVED' },
    select: { id: true, type: true, storagePath: true, size: true, mimeType: true },
  });
  if (!document) return null;
  const events = await client.recruitmentEvent.findMany({
    where: documentEvidenceWhere(applicationId, documentId),
    select: DOCUMENT_EVIDENCE_SELECT,
    take: 2,
  });
  const digest = matchingDocumentDigest(document, events);
  return digest ? { ...document, digest } : null;
}

const CEDULA_REGEX = /^\d{3}-\d{7}-\d{1}$/;

/**
 * Version of the legal agreement presented during onboarding. Bump this when
 * the contract text changes so the accepted version is traceable per user.
 */
function termsMarker(now: Date, version: string): string {
  return `[TERMS_ACCEPTED] signed at ${now.toISOString()} (v${version})`;
}

const BankingDetailsSchema = z.object({
  bankName: z.string().min(1, 'Selecciona un banco').trim(),
  bankAccount: z.string().min(5, 'El número de cuenta debe tener al menos 5 dígitos').regex(/^\d+$/, 'Solo números permitidos').trim(),
  bankAccountType: z.enum(['Ahorro', 'Corriente'], { message: 'Selecciona el tipo de cuenta' }),
  bankCedula: z.string().regex(CEDULA_REGEX, 'Formato de cédula: XXX-XXXXXXX-X').trim(),
});

/**
 * Accept the currently published legal terms.
 * Re-acceptance remains available after onboarding completion so existing
 * interpreters can consent to newly published agreement versions.
 */
export async function acceptTerms(expectedAgreementId: string): Promise<ActionResult> {
  const auth = await validateAction();
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };

  try {
    const actor = auth.user;
    const isAuthJsUser = actor.provider === 'authjs';

    // Legal re-acceptance remains available after onboarding completion.
    // A newly published version must be accepted even by active interpreters.

    const now = new Date();
    const requestHeaders = await headers();
    const signerUserAgent = requestHeaders.get('user-agent');
    let changedInterpreterId = actor.interpreterId ?? null;

    if (!expectedAgreementId || expectedAgreementId.length > 100) {
      return { success: false, error: 'Actualiza la página y vuelve a revisar el acuerdo vigente.', code: 'VALIDATION_ERROR' };
    }

    if (isAuthJsUser) {
      if (!actor.interpreterId) {
        return { success: false, error: 'No hay un perfil de intérprete vinculado a esta cuenta.', code: 'NOT_FOUND' };
      }
      await db.$transaction(async (tx) => {
        const current = await recordCurrentLegalAcceptance(tx, {
          interpreterId: actor.interpreterId,
          email: actor.email || 'unknown',
          userAgent: signerUserAgent,
          source: 'onboarding',
        });
        if (current.id !== expectedAgreementId) throw new Error('LEGAL_VERSION_CHANGED');
        const interpreter = await tx.interpreter.findUnique({
          where: { id: actor.interpreterId! },
          select: { notas: true },
        });
        const notes = interpreter?.notas || '';
        if (!notes.includes(`v${current.version}`)) {
          await tx.interpreter.update({
            where: { id: actor.interpreterId! },
            data: { notas: `${notes}\n${termsMarker(now, current.version)}`.trim() },
            select: { id: true },
          });
        }
        changedInterpreterId = actor.interpreterId;
      });
    } else {
      await db.$transaction(async (tx) => {
        const profile = await tx.userProfile.update({
          where: { id: actor.userId },
          data: { termsAcceptedAt: now, signatureDate: now },
          select: { interpreterId: true },
        });
        const current = await recordCurrentLegalAcceptance(tx, {
          userId: actor.userId,
          interpreterId: actor.interpreterId ?? null,
          email: actor.email || 'unknown',
          userAgent: signerUserAgent,
          source: 'onboarding',
        });
        if (current.id !== expectedAgreementId) throw new Error('LEGAL_VERSION_CHANGED');
        if (profile?.interpreterId) {
          changedInterpreterId = profile.interpreterId;
          const interpreter = await tx.interpreter.findUnique({
            where: { id: profile.interpreterId },
            select: { notas: true },
          });
          const notes = interpreter?.notas || '';
          if (!notes.includes(`v${current.version}`)) {
            await tx.interpreter.update({
              where: { id: profile.interpreterId },
              data: { notas: `${notes}\n${termsMarker(now, current.version)}`.trim() },
              select: { id: true },
            });
          }
        }
      });
    }

    revalidateInterpreterProfileRecords(changedInterpreterId);
    return { success: true };
  } catch (error) {
    if (error instanceof Error && error.message === 'LEGAL_VERSION_CHANGED') {
      return { success: false, error: 'El acuerdo vigente cambió mientras lo leías. Recarga la página y revisa la nueva versión antes de aceptar.', code: 'BAD_REQUEST' };
    }
    // The database's partial unique indexes are the final concurrency guard.
    // If another tab/request committed this exact acceptance first, treat the
    // uniqueness conflict as an idempotent success only when this version is
    // still current and the same stable identity has its verified acceptance.
    const errorTarget = typeof error === 'object' && error !== null && 'meta' in error
      && typeof error.meta === 'object' && error.meta !== null && 'target' in error.meta
      ? error.meta.target
      : null;
    const errorTargetText = Array.isArray(errorTarget)
      ? errorTarget.join(',')
      : typeof errorTarget === 'string' ? errorTarget : '';
    const isAcceptanceUniqueConflict = typeof error === 'object' && error !== null
      && 'code' in error && error.code === 'P2002'
      && (errorTargetText.includes('legal_acceptance_user_version_unique')
        || errorTargetText.includes('legal_acceptance_interpreter_version_unique'));
    if (isAcceptanceUniqueConflict) {
      const current = await db.legalAgreementVersion.findFirst({
        where: { agreementKey: 'freelance-services', status: 'PUBLISHED', publishedAt: { not: null } },
        orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
        select: { id: true },
      });
      const identity = auth.user.provider === 'authjs'
        ? { interpreterId: auth.user.interpreterId }
        : { userId: auth.user.userId };
      if (current?.id === expectedAgreementId && await hasCurrentLegalAcceptance(identity)) {
        revalidateInterpreterProfileRecords(auth.user.interpreterId ?? null);
        return { success: true };
      }
    }
    if (error instanceof Error && error.message === 'LEGAL_ACCEPTANCE_INTEGRITY_ERROR') {
      return { success: false, error: 'La aceptación registrada no coincide con el contenido vigente. Contacta al administrador para revisar la evidencia.', code: 'INTERNAL_ERROR' };
    }
    if (error instanceof Error && error.message.includes('No published legal agreement')) {
      return { success: false, error: 'No hay un acuerdo publicado para aceptar. Contacta al administrador.', code: 'BAD_REQUEST' };
    }
    console.error('[ONBOARDING] acceptTerms error:', error);
    return { success: false, error: 'Error inesperado al procesar la firma', code: 'INTERNAL_ERROR' };
  }
}

/**
 * Save RD banking details for the interpreter's payment profile.
 * GUARD: Rejects if onboarding is already complete (canonical state).
 */
export async function saveBankingDetails(data: {
  bankName: string;
  bankAccount: string;
  bankAccountType?: string;
  bankCedula: string;
}): Promise<ActionResult> {
  const auth = await validateAction();
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };

  try {
    const actor = auth.user;
    const isAuthJsUser = actor.provider === 'authjs';

    // ── Guard: block if onboarding already completed (canonical state) ──
    if (!isAuthJsUser) {
      const existingProfile = await db.userProfile.findUnique({
        where: { id: actor.userId },
        select: { onboardingComplete: true },
      });
      if (existingProfile?.onboardingComplete) {
        return { success: false, error: 'Onboarding ya fue completado — los datos bancarios no pueden ser modificados', code: 'CONFLICT' };
      }
    } else if (actor.interpreterId) {
      const existingInterpreter = await db.interpreter.findUnique({
        where: { id: actor.interpreterId },
        select: { documentosCompleto: true },
      });
      if (existingInterpreter?.documentosCompleto) {
        return { success: false, error: 'Onboarding ya fue completado — los datos bancarios no pueden ser modificados', code: 'CONFLICT' };
      }
    }

    const validated = BankingDetailsSchema.parse(data);
    let changedInterpreterId = actor.interpreterId ?? null;

    if (isAuthJsUser) {
      if (actor.interpreterId) {
        await db.interpreter.update({
          where: { id: actor.interpreterId },
          data: {
            banco: validated.bankName,
            cuentaPago: validated.bankAccount,
            tipoCuenta: validated.bankAccountType,
            cedulaRnc: validated.bankCedula,
          },
          select: { id: true }
        });
        changedInterpreterId = actor.interpreterId;
      } else {
        return { success: false, error: 'No interpreter profile linked to this RBAC user', code: 'NOT_FOUND' };
      }
    } else {
      // ── Execute in Transaction for Supabase User ──────────────────────────
      await db.$transaction(async (tx) => {
        // 1. Update User Profile
        const profile = await tx.userProfile.update({
          where: { id: actor.userId },
          data: {
            bankName: validated.bankName,
            bankAccount: validated.bankAccount,
            bankAccountType: validated.bankAccountType,
            bankCedula: validated.bankCedula,
          },
          select: { interpreterId: true }
        });

        // 2. Sync with Interpreter record if linked
        if (profile?.interpreterId) {
          changedInterpreterId = profile.interpreterId;
          await tx.interpreter.update({
            where: { id: profile.interpreterId },
            data: {
              banco: validated.bankName,
              cuentaPago: validated.bankAccount,
              tipoCuenta: validated.bankAccountType,
              cedulaRnc: validated.bankCedula,
            },
            select: { id: true }
          });
        }
      });
    }

    revalidateInterpreterProfileRecords(changedInterpreterId);
    return { success: true };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { success: false, error: 'Datos bancarios inválidos', code: 'VALIDATION_ERROR' };
    }
    console.error('[ONBOARDING] saveBankingDetails error:', error);
    return { success: false, error: 'Ocurrió un error inesperado al guardar los datos', code: 'INTERNAL_ERROR' };
  }
}

/**
 * Mark onboarding as complete — enables full dashboard access.
 * GUARD: Rejects if onboarding was already completed (canonical state).
 * Updates BOTH canonical and legacy fields in a single transaction for Supabase users.
 */
export async function completeOnboarding(): Promise<ActionResult> {
  const auth = await validateAction('interpreter');
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };

  try {
    const actor = auth.user;
    const interpreterId = actor.interpreterId;
    if (actor.role !== 'interpreter' || typeof interpreterId !== 'number' ||
        !Number.isSafeInteger(interpreterId) || interpreterId <= 0) {
      return { success: false, error: 'No hay un perfil de intérprete autorizado para finalizar.', code: 'UNAUTHORIZED' };
    }
    const isAuthJsUser = actor.provider === 'authjs';
    if (!isAuthJsUser && (actor.provider !== 'supabase' || actor.profileId !== actor.userId)) {
      return { success: false, error: 'La cuenta no tiene un perfil autorizado.', code: 'UNAUTHORIZED' };
    }
    // A candidate link alone does not authorize activation. The canonical
    // hired-interpreter association must match the authenticated identity.
    const hiredWhere = {
      hiredInterpreterId: interpreterId,
      status: 'HIRED' as const,
      ...(actor.candidateId != null ? { candidateId: actor.candidateId } : {}),
    };
    const hasCurrentAgreement = await hasCurrentLegalAcceptance(
      isAuthJsUser ? { interpreterId: actor.interpreterId } : { userId: actor.userId }
    );
    let changedInterpreterId = actor.interpreterId ?? null;

    // ── Guard: prevent re-submission if already complete AND verify the
    //    required steps (terms + banking) were actually completed. ──
    if (!isAuthJsUser) {
      const existingProfile = await db.userProfile.findUnique({
        where: { id: actor.userId },
        select: {
          onboardingComplete: true,
          interpreterId: true,
          role: true,
          termsAcceptedAt: true,
          bankName: true,
          bankAccount: true,
          bankAccountType: true,
          bankCedula: true,
        },
      });
      if (existingProfile?.onboardingComplete) {
        return { success: false, error: 'Onboarding ya fue completado previamente', code: 'CONFLICT' };
      }
      if (!existingProfile || existingProfile.interpreterId !== interpreterId || existingProfile.role !== 'interpreter') {
        return { success: false, error: 'La vinculación del perfil no coincide con la cuenta autenticada.', code: 'UNAUTHORIZED' };
      }
      const hasTerms = hasCurrentAgreement;
      const hasBanking = !!(existingProfile?.bankName && existingProfile?.bankAccount && existingProfile?.bankAccountType && existingProfile?.bankCedula);
      if (!hasTerms || !hasBanking) {
        return { success: false, error: 'Completa la aceptación de términos y los datos bancarios antes de finalizar', code: 'BAD_REQUEST' };
      }
    } else if (actor.interpreterId) {
      const existingInterpreter = await db.interpreter.findUnique({
        where: { id: actor.interpreterId },
        select: {
          documentosCompleto: true,
          banco: true,
          cuentaPago: true,
          tipoCuenta: true,
          cedulaRnc: true,
          notas: true,
        },
      });
      if (existingInterpreter?.documentosCompleto) {
        return { success: false, error: 'Onboarding ya fue completado previamente', code: 'CONFLICT' };
      }
      const hasTerms = hasCurrentAgreement;
      const hasBanking = !!(existingInterpreter?.banco && existingInterpreter?.cuentaPago && existingInterpreter?.tipoCuenta && existingInterpreter?.cedulaRnc);
      if (!hasTerms || !hasBanking) {
        return { success: false, error: 'Completa la aceptación de términos y los datos bancarios antes de finalizar', code: 'BAD_REQUEST' };
      }
    }

    // Identity confirmation is a hiring requirement: an uploaded ID is not
    // enough. An administrator must approve the exact document on file.
    const application = await db.recruitmentApplication.findFirst({
      where: hiredWhere, select: { id: true },
    });
    const applicationId = application?.id;
    const approvedIdentityId = applicationId
      ? await currentApprovedIdentityId(applicationId)
      : null;
    if (!applicationId || !approvedIdentityId) {
      return {
        success: false,
        error: 'La identificación debe estar aprobada por el administrador antes de finalizar el onboarding.',
        code: 'BAD_REQUEST',
      };
    }

    const mode = documentEvidenceMode();
    if (mode === 'invalid') {
      return { success: false, error: 'La revisión de seguridad no está disponible. Inténtalo más tarde.', code: 'SERVICE_UNAVAILABLE' };
    }
    // Verify the stored bytes outside the database transaction. The
    // compatibility mode does not perform additional reads or Storage I/O.
    const evidence = mode === 'required'
      ? await approvedIdentityEvidence(applicationId, approvedIdentityId)
      : null;
    if (mode === 'required' && (!evidence || !(await readVerifiedDocumentBytes(
      evidence.storagePath, evidence.size, evidence.digest,
    )))) {
      return { success: false, error: 'No se pudo verificar la seguridad de la identificación aprobada. Solicita una nueva carga o inténtalo más tarde.', code: 'BAD_REQUEST' };
    }

    // Re-read the exact approval and evidence in the same serializable
    // transaction as the activation write. No Storage or scanner I/O here.
    const completed = await db.$transaction(async (tx) => {
      const hired = await tx.recruitmentApplication.findFirst({
        where: { ...hiredWhere, id: applicationId }, select: { id: true },
      });
      if (hired?.id !== applicationId) return false;
      if (await currentApprovedIdentityId(applicationId, tx) !== approvedIdentityId) return false;
      if (mode === 'required') {
        const current = await approvedIdentityEvidence(applicationId, approvedIdentityId, tx);
        if (!evidence || !current || current.digest !== evidence.digest ||
            current.storagePath !== evidence.storagePath || current.size !== evidence.size ||
            current.mimeType !== evidence.mimeType) return false;
      }
      if (isAuthJsUser) {
        const interpreter = await tx.interpreter.findUnique({
          where: { id: interpreterId },
          select: { documentosCompleto: true, banco: true, cuentaPago: true, tipoCuenta: true, cedulaRnc: true },
        });
        if (!interpreter || interpreter.documentosCompleto ||
            !interpreter.banco || !interpreter.cuentaPago || !interpreter.tipoCuenta || !interpreter.cedulaRnc) return false;
      } else {
        const profile = await tx.userProfile.findUnique({
          where: { id: actor.userId },
          select: { interpreterId: true, role: true, onboardingComplete: true,
            bankName: true, bankAccount: true, bankAccountType: true, bankCedula: true },
        });
        if (!profile || profile.interpreterId !== interpreterId || profile.role !== 'interpreter' ||
            profile.onboardingComplete || !profile.bankName || !profile.bankAccount ||
            !profile.bankAccountType || !profile.bankCedula) return false;
        await tx.userProfile.update({
          where: { id: actor.userId, interpreterId, role: 'interpreter', onboardingComplete: false },
          data: { onboardingComplete: true },
          select: { interpreterId: true },
        });
      }
      // Always write to the authenticated interpreter ID, never a newly
      // returned or changed profile association.
      await tx.interpreter.update({
        where: { id: interpreterId },
        data: { documentosCompleto: true, metodoPago: 'Transferencia Bancaria', status: 'Activo' },
        select: { id: true },
      });
      changedInterpreterId = interpreterId;
      return true;
    }, { isolationLevel: 'Serializable' });
    if (!completed) {
      return { success: false, error: 'El expediente o el perfil cambió durante la finalización. Actualiza la página y revisa los requisitos.', code: 'CONFLICT' };
    }

    revalidateInterpreterProfileRecords(changedInterpreterId);
    return { success: true };
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2034') {
      return { success: false, error: 'El expediente cambió durante la finalización. Actualiza la página e inténtalo de nuevo.', code: 'CONFLICT' };
    }
    console.error('[ONBOARDING] completeOnboarding error:', error instanceof Error ? 'Error' : 'UnknownError');
    return { success: false, error: 'Error inesperado al finalizar el onboarding', code: 'INTERNAL_ERROR' };
  }
}

/**
 * Get onboarding status for the current user.
 * Returns canonical state for Supabase users, legacy state for Auth.js users.
 */
export async function getOnboardingStatus(): Promise<ActionResult<{
  termsAccepted: boolean;
  bankingComplete: boolean;
  identityApproved: boolean;
  onboardingComplete: boolean;
}>> {
  const auth = await validateAction();
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };

  try {
    const actor = auth.user;
    const isAuthJsUser = actor.provider === 'authjs';

    const currentTermsAccepted = await hasCurrentLegalAcceptance(
      isAuthJsUser ? { interpreterId: actor.interpreterId } : { userId: actor.userId }
    );
    const applicationId = await findOwnedApplicationId(actor);
    const identityApproved = applicationId
      ? await hasApprovedIdentityDocument(applicationId)
      : false;

    if (isAuthJsUser) {
      if (!actor.interpreterId) {
        return {
          success: true,
          data: {
            termsAccepted: false,
            bankingComplete: false,
            identityApproved,
            onboardingComplete: false
          }
        };
      }

      const interpreter = await db.interpreter.findUnique({
        where: { id: actor.interpreterId },
        select: {
          documentosCompleto: true,
          banco: true,
          cuentaPago: true,
          tipoCuenta: true,
          cedulaRnc: true,
          notas: true
        }
      });

      if (!interpreter) return { success: false, error: 'Interpreter profile not found', code: 'NOT_FOUND' };

      const termsAccepted = currentTermsAccepted;
      const bankingComplete = !!(interpreter.banco && interpreter.cuentaPago && interpreter.tipoCuenta && interpreter.cedulaRnc);
      const onboardingComplete = !!interpreter.documentosCompleto;

      return {
        success: true,
        data: {
          termsAccepted,
          bankingComplete,
          identityApproved,
          onboardingComplete
        }
      };
    } else {
      const profile = await db.userProfile.findUnique({
        where: { id: actor.userId },
        select: {
          termsAcceptedAt: true,
          bankName: true,
          bankAccount: true,
          bankAccountType: true,
          bankCedula: true,
          onboardingComplete: true
        }
      });

      if (!profile) return { success: false, error: 'Profile not found', code: 'NOT_FOUND' };

      return {
        success: true,
        data: {
          termsAccepted: currentTermsAccepted,
          bankingComplete: !!(profile.bankName && profile.bankAccount && profile.bankAccountType && profile.bankCedula),
          identityApproved,
          onboardingComplete: profile.onboardingComplete,
        },
      };
    }
  } catch (err) {
    console.error('[ONBOARDING] getOnboardingStatus error:', err);
    return { success: false, error: 'Error fetching onboarding status', code: 'INTERNAL_ERROR' };
  }
}