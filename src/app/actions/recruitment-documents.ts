'use server';

import { createHash } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { validateAction } from '@/lib/auth/actions';
import prisma from '@/lib/prisma';
import type { ActionResult } from '@/lib/types';
import { isApplicationTerminal } from '@/services/recruitment/funnel';
import { scanRecruitmentDocument } from '@/lib/recruitment/document-malware-scan';
import { documentEvidenceMode, hasMatchingDocumentEvidence, matchingDocumentDigest, DOCUMENT_EVIDENCE_SELECT, documentEvidenceWhere } from '@/lib/recruitment/document-scan-evidence';
import type { RecruitmentDocumentStatus, RecruitmentDocumentType } from '@/lib/prisma-types';
import {
  buildDocumentStoragePath,
  RECRUITMENT_DOCUMENT_MAX_BYTES,
  findOwnedApplicationId,
  hasApprovedIdentityDocument,
  isUploadableDocumentType,
  signDocumentPath,
  readVerifiedDocumentBytes,
  uploadDocumentObject,
  validateDocumentFile,
  type UploadableDocumentType,
} from '@/lib/recruitment/documents';

export type RecruitmentDocumentView = {
  id: string;
  type: RecruitmentDocumentType;
  status: RecruitmentDocumentStatus;
  mimeType: string;
  size: number;
  createdAt: string;
  reviewedAt: string | null;
  rejectionReason: string | null;
  downloadUrl: string | null;
  securityReview?: 'evidence-recorded' | 'blocked';
};

type UploadResult = {
  id: string;
  type: UploadableDocumentType;
  status: RecruitmentDocumentStatus;
};

type UploadedFile = Blob & { name?: string };

const MAX_EVIDENCE_EVENTS = 500;

const SUPERSEDED_REASON = 'Reemplazado por una carga más reciente';

const REVIEW_DECISIONS = ['APPROVED', 'REJECTED'] as const;
type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

function asUploadedFile(value: FormDataEntryValue | null): UploadedFile | null {
  if (!value || typeof value === 'string') return null;
  if (typeof (value as Blob).arrayBuffer !== 'function') return null;
  return value as UploadedFile;
}

async function toViews(applicationId: string, type?: UploadableDocumentType): Promise<RecruitmentDocumentView[]> {
  const documents = await prisma.recruitmentDocument.findMany({
    where: { applicationId, ...(type ? { type } : {}) },
    ...(type ? { take: 1 } : {}),
    orderBy: [{ type: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      type: true,
      status: true,
      mimeType: true,
      size: true,
      createdAt: true,
      reviewedAt: true,
      rejectionReason: true,
      storagePath: true,
    },
  });

  const mode = documentEvidenceMode();
  // Bound the application-scoped metadata query. Do not silently treat a
  // truncated history as complete or query evidence in compatibility mode.
  const events = mode === 'required' && documents.length > 0
    ? await prisma.recruitmentEvent.findMany({
      where: { applicationId, eventType: 'DOCUMENT_UPLOADED' },
      select: DOCUMENT_EVIDENCE_SELECT,
      take: MAX_EVIDENCE_EVENTS + 1,
    })
    : [];
  return Promise.all(documents.map(async (document) => {
    const permitted = mode === 'compatibility' || (mode === 'required' &&
      events.length <= MAX_EVIDENCE_EVENTS && hasMatchingDocumentEvidence(document, events));
    return {
      id: document.id,
      type: document.type,
      status: document.status,
      mimeType: document.mimeType,
      size: document.size,
      createdAt: document.createdAt.toISOString(),
      reviewedAt: document.reviewedAt?.toISOString() ?? null,
      rejectionReason: document.rejectionReason,
      ...(mode === 'compatibility' ? {} : { securityReview: permitted ? 'evidence-recorded' as const : 'blocked' as const }),
      downloadUrl: !permitted ? null : mode === 'required'
        ? '/api/recruitment/documents/' + encodeURIComponent(document.id) + '/download'
        : await signDocumentPath(document.storagePath),
    };
  }));
}

/**
 * Candidate CV and identity: authenticated, nonterminal recruitment application.
 * Interpreter identity: existing onboarding path.
 * Both are bound to the authenticated actor's recruitment application.
 */
export async function uploadRecruitmentDocumentAction(
  formData: FormData
): Promise<ActionResult<UploadResult>> {
  const auth = await validateAction();
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };

  const rawType = formData.get('type');
  if (!isUploadableDocumentType(rawType)) {
    return { success: false, error: 'Tipo de documento no válido.', code: 'VALIDATION_ERROR' };
  }
  const type = rawType;
  const actor = auth.user;
  if (type === 'CV' && actor.role !== 'candidate') {
    return { success: false, error: 'Solo el candidato puede subir su currículum.', code: 'UNAUTHORIZED' };
  }
  if (type === 'IDENTITY' && actor.role !== 'interpreter' && actor.role !== 'candidate') {
    return { success: false, error: 'Solo el candidato o intérprete puede subir su identificación.', code: 'UNAUTHORIZED' };
  }

  const file = asUploadedFile(formData.get('file'));
  if (!file) return { success: false, error: 'Selecciona un archivo.', code: 'VALIDATION_ERROR' };

  if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > RECRUITMENT_DOCUMENT_MAX_BYTES) {
    return { success: false, error: 'Selecciona un archivo válido de hasta 10 MB.', code: 'VALIDATION_ERROR' };
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { success: false, error: 'No se pudo leer el archivo. Inténtalo de nuevo.', code: 'VALIDATION_ERROR' };
  }

  const checked = validateDocumentFile(type, {
    name: file.name ?? type.toLowerCase(),
    type: file.type,
    size: bytes.byteLength,
    bytes,
  });
  if (!checked.valid) return { success: false, error: checked.error, code: 'VALIDATION_ERROR' };
  if (actor.role === 'candidate' && type === 'IDENTITY' && checked.mimeType !== 'application/pdf') {
    return { success: false, error: 'Adjunta ambas caras de tu cédula en un solo archivo PDF.', code: 'VALIDATION_ERROR' };
  }

  try {
    const applicationId = await findOwnedApplicationId(actor);
    if (!applicationId) {
      return { success: false, error: 'No hay una postulación vinculada a esta cuenta.', code: 'NOT_FOUND' };
    }

    if (actor.role === 'candidate') {
      const application = await prisma.recruitmentApplication.findUnique({
        where: { id: applicationId }, select: { candidateId: true, status: true },
      });
      if (!application || application.candidateId !== actor.candidateId || isApplicationTerminal(application.status)) {
        return { success: false, error: 'La postulación ya no permite cargar documentos.', code: 'UNAUTHORIZED' };
      }
    }

    // Scan only after resolving the authenticated owner, before any Storage
    // write or replacement of the previously accepted document.
    const scan = await scanRecruitmentDocument(bytes);
    if (scan === 'blocked') {
      return { success: false, error: 'El archivo no superó la revisión de seguridad. Selecciona otro documento.', code: 'VALIDATION_ERROR' };
    }
    if (scan !== 'clean' && scan !== 'not-required') {
      return { success: false, error: 'La revisión de seguridad no está disponible. Inténtalo más tarde.', code: 'SERVICE_UNAVAILABLE' };
    }

    const path = buildDocumentStoragePath(
      applicationId,
      type,
      file.name ?? type.toLowerCase(),
      checked.extension
    );
    // The verdict describes the bytes sent to clamd, not a later download.
    // Do not claim an analysis occurred when compatibility mode is enabled.
    const scanEvidence = {
      version: 1,
      verdict: scan === 'clean' ? 'clean' : 'not-scanned',
      engine: scan === 'clean' ? 'clamd' : null,
      sha256: scan === 'clean' ? createHash('sha256').update(bytes).digest('hex') : null,
      objectKeySha256: createHash('sha256').update(path, 'utf8').digest('hex'),
      checkedAt: scan === 'clean' ? new Date().toISOString() : null,
      size: bytes.byteLength,
      mimeType: checked.mimeType,
    };
    await uploadDocumentObject(path, bytes, checked.mimeType);

    // Only one active document per type is authoritative. Re-uploads supersede
    // the previous file and must return it to review status.
    const created = await prisma.$transaction(async (tx) => {
      const application = await tx.recruitmentApplication.findUnique({
        where: { id: applicationId }, select: { candidateId: true, status: true },
      });
      if (!application || (actor.role === 'candidate' &&
        (application.candidateId !== actor.candidateId || isApplicationTerminal(application.status)))) {
        throw new Error('APPLICATION_DOCUMENT_UPLOAD_CLOSED');
      }
      await tx.recruitmentDocument.updateMany({
        where: { applicationId, type, status: { not: 'REJECTED' } },
        data: { status: 'REJECTED', rejectionReason: SUPERSEDED_REASON, reviewedAt: new Date() },
      });
      const document = await tx.recruitmentDocument.create({
        data: {
          applicationId,
          type,
          storagePath: path,
          mimeType: checked.mimeType,
          size: bytes.byteLength,
          status: 'UPLOADED',
        },
        select: { id: true, status: true },
      });
      // Same-state audit only. The application state machine and version
      // remain untouched; never publish notifications or email from this event.
      await tx.recruitmentEvent.create({
        data: {
          applicationId,
          eventType: 'DOCUMENT_UPLOADED',
          fromStatus: application.status,
          toStatus: application.status,
          actorType: actor.role,
          actorId: actor.userId,
          metadata: { documentId: document.id, documentType: type, scanEvidence },
        },
      });
      return document;
    }, { isolationLevel: 'Serializable' });

    revalidatePath('/candidate');
    revalidatePath('/onboarding');
    revalidatePath('/recruitment');
    return { success: true, data: { id: created.id, type, status: created.status } };
  } catch {
    return { success: false, error: 'No se pudo guardar el documento. Inténtalo de nuevo.', code: 'SERVICE_UNAVAILABLE' };
  }
}

export async function listMyRecruitmentDocumentsAction(type?: UploadableDocumentType): Promise<
  ActionResult<{ documents: RecruitmentDocumentView[]; identityApproved: boolean }>
> {
  const auth = await validateAction();
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };

  if (auth.user.role !== 'candidate' && auth.user.role !== 'interpreter') {
    return { success: false, error: 'Acceso no autorizado.', code: 'UNAUTHORIZED' };
  }
  if (type !== undefined && !isUploadableDocumentType(type)) {
    return { success: false, error: 'Tipo de documento no válido.', code: 'VALIDATION_ERROR' };
  }

  try {
    const applicationId = await findOwnedApplicationId(auth.user);
    if (!applicationId) return { success: false, error: 'Postulación no encontrada.', code: 'NOT_FOUND' };
    const [documents, identityApproved] = await Promise.all([
      toViews(applicationId, type),
      hasApprovedIdentityDocument(applicationId),
    ]);
    return { success: true, data: { documents, identityApproved } };
  } catch {
    return { success: false, error: 'No se pudieron cargar tus documentos.', code: 'SERVICE_UNAVAILABLE' };
  }
}

export async function listCandidateDocumentsAction(
  candidateId: number
): Promise<ActionResult<{ documents: RecruitmentDocumentView[] }>> {
  const auth = await validateAction('admin');
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };
  if (auth.user.role !== 'admin') {
    return { success: false, error: 'Access denied: insufficient permissions', code: 'UNAUTHORIZED' };
  }
  if (!Number.isSafeInteger(candidateId) || candidateId <= 0) {
    return { success: false, error: 'Candidato no válido.', code: 'BAD_REQUEST' };
  }

  try {
    const application = await prisma.recruitmentApplication.findUnique({
      where: { candidateId },
      select: { id: true },
    });
    if (!application) return { success: false, error: 'Postulación no encontrada.', code: 'NOT_FOUND' };
    return { success: true, data: { documents: await toViews(application.id) } };
  } catch {
    return { success: false, error: 'No se pudieron cargar los documentos.', code: 'SERVICE_UNAVAILABLE' };
  }
}

export async function reviewRecruitmentDocumentAction(input: {
  documentId: string;
  decision: ReviewDecision;
  rejectionReason?: string;
}): Promise<ActionResult<{ id: string; status: RecruitmentDocumentStatus }>> {
  const auth = await validateAction('admin');
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };
  if (auth.user.role !== 'admin') {
    return { success: false, error: 'Access denied: insufficient permissions', code: 'UNAUTHORIZED' };
  }

  const documentId = input?.documentId;
  if (typeof documentId !== 'string' || !documentId.trim()) {
    return { success: false, error: 'Documento no válido.', code: 'BAD_REQUEST' };
  }
  if (!REVIEW_DECISIONS.includes(input?.decision)) {
    return { success: false, error: 'Decisión no válida.', code: 'BAD_REQUEST' };
  }
  if (input.decision === 'REJECTED' && !input.rejectionReason?.trim()) {
    return { success: false, error: 'Indica el motivo del rechazo.', code: 'VALIDATION_ERROR' };
  }

  try {
    const document = await prisma.recruitmentDocument.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        applicationId: true,
        type: true,
        status: true,
        rejectionReason: true,
        storagePath: true,
        size: true,
        mimeType: true,
        application: { select: { status: true } },
      },
    });
    if (!document) return { success: false, error: 'Documento no encontrado.', code: 'NOT_FOUND' };
    if (document.status === 'REJECTED' && document.rejectionReason === SUPERSEDED_REASON) {
      return { success: false, error: 'Este archivo fue reemplazado. Revisa el documento vigente.', code: 'BAD_REQUEST' };
    }
    if (document.status === 'REJECTED' && input.decision === 'APPROVED') {
      return { success: false, error: 'Solicita una nueva carga para revisar un documento rechazado.', code: 'BAD_REQUEST' };
    }
    if (document.status === input.decision) {
      return { success: true, data: { id: document.id, status: document.status } };
    }

    const mode = documentEvidenceMode();
    let verifiedDigest: string | null = null;
    if (input.decision === 'APPROVED' && mode !== 'compatibility') {
      if (mode === 'required') {
        const events = await prisma.recruitmentEvent.findMany({
          where: documentEvidenceWhere(document.applicationId, document.id),
          select: DOCUMENT_EVIDENCE_SELECT, take: 2,
        });
        verifiedDigest = matchingDocumentDigest(document, events);
      }
      if (!verifiedDigest || !(await readVerifiedDocumentBytes(document.storagePath, document.size, verifiedDigest))) {
        return { success: false, error: 'No se pudo verificar la integridad del documento. Solicita una nueva carga o vuelve a intentarlo.', code: 'BAD_REQUEST' };
      }
    }
    const now = new Date();
    const changed = await prisma.$transaction(async (tx) => {
      if (input.decision === 'APPROVED' && mode !== 'compatibility') {
        if (mode !== 'required') return 'security-blocked' as const;
        const events = await tx.recruitmentEvent.findMany({
          where: documentEvidenceWhere(document.applicationId, document.id),
          select: DOCUMENT_EVIDENCE_SELECT,
          take: 2,
        });
        if (!verifiedDigest || matchingDocumentDigest(document, events, now) !== verifiedDigest) return 'security-blocked' as const;
      }
      const updated = await tx.recruitmentDocument.updateMany({
        where: {
          id: document.id, status: document.status, rejectionReason: document.rejectionReason,
          ...(input.decision === 'APPROVED' && mode === 'required' ? {
            storagePath: document.storagePath, size: document.size, mimeType: document.mimeType,
          } : {}),
        },
        data: {
          status: input.decision,
          reviewedAt: now,
          reviewedBy: auth.user.userId,
          rejectionReason: input.decision === 'REJECTED' ? input.rejectionReason!.trim() : null,
        },
      });
      if (updated.count !== 1) return false;
      await tx.recruitmentEvent.create({
        data: {
          applicationId: document.applicationId,
          eventType: input.decision === 'APPROVED' ? 'DOCUMENT_APPROVED' : 'DOCUMENT_REJECTED',
          fromStatus: document.application.status,
          toStatus: document.application.status,
          actorType: 'admin',
          actorId: auth.user.userId,
          metadata: { documentId: document.id, documentType: document.type },
        },
      });
      return true;
    }, { isolationLevel: 'Serializable' });
    if (changed === 'security-blocked') {
      return { success: false, error: 'No hay evidencia de seguridad válida para aprobar este documento. Solicita una nueva carga.', code: 'BAD_REQUEST' };
    }
    if (!changed) return { success: false, error: 'El documento cambió durante la revisión. Actualiza el expediente.', code: 'BAD_REQUEST' };

    revalidatePath('/candidate');
    revalidatePath('/onboarding');
    revalidatePath('/recruitment');
    return { success: true, data: { id: document.id, status: input.decision } };
  } catch {
    return { success: false, error: 'No se pudo actualizar la revisión.', code: 'INTERNAL_ERROR' };
  }
}
