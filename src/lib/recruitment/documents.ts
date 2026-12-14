import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { CurrentActor } from '@/lib/auth/current-actor';
import prisma from '@/lib/prisma';
import { createAbortableAdminStorage, supabaseAdmin } from '@/lib/supabase/admin';
import type { RecruitmentDocumentType } from '@/lib/prisma-types';
import { matchingDocumentDigest, DOCUMENT_EVIDENCE_SELECT, documentEvidenceWhere } from './document-scan-evidence';

export const RECRUITMENT_DOCUMENT_BUCKET = 'recruitment-documents';
export const RECRUITMENT_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const RECRUITMENT_DOCUMENT_SIGN_SECONDS = 10 * 60;

export type UploadableDocumentType = Extract<RecruitmentDocumentType, 'CV' | 'IDENTITY'>;

type DocumentFile = {
  name: string;
  type: string;
  size: number;
  bytes: Uint8Array;
};

type FormatRule = {
  extension: string;
  mimeTypes: readonly string[];
  matches: (bytes: Uint8Array) => boolean;
};

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);
}

const FORMAT_RULES: Record<string, FormatRule> = {
  pdf: {
    extension: '.pdf',
    mimeTypes: ['application/pdf'],
    matches: (bytes) => startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]),
  },
  png: {
    extension: '.png',
    mimeTypes: ['image/png'],
    matches: (bytes) => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  jpeg: {
    extension: '.jpg',
    mimeTypes: ['image/jpeg'],
    matches: (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]),
  },
  docx: {
    extension: '.docx',
    mimeTypes: [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    matches: (bytes) => startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]),
  },
  doc: {
    extension: '.doc',
    mimeTypes: ['application/msword'],
    matches: (bytes) => startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  },
};

const ALLOWED_FORMATS: Record<UploadableDocumentType, readonly string[]> = {
  CV: ['pdf', 'docx', 'doc'],
  IDENTITY: ['pdf', 'png', 'jpeg'],
};

export function isUploadableDocumentType(value: unknown): value is UploadableDocumentType {
  return value === 'CV' || value === 'IDENTITY';
}

/** Validate declared MIME, real bytes and size before anything touches storage. */
export function validateDocumentFile(
  type: UploadableDocumentType,
  file: DocumentFile
): { valid: true; extension: string; mimeType: string } | { valid: false; error: string } {
  if (!Number.isSafeInteger(file.size) || file.size <= 0) {
    return { valid: false, error: 'El archivo está vacío o tiene un tamaño inválido.' };
  }
  if (file.size > RECRUITMENT_DOCUMENT_MAX_BYTES) {
    return { valid: false, error: 'El archivo no puede superar los 10 MB.' };
  }

  const normalizedMime = file.type.trim().toLowerCase().split(';')[0];
  const format = ALLOWED_FORMATS[type]
    .map((key) => FORMAT_RULES[key])
    .find((rule) => rule.mimeTypes.includes(normalizedMime) && rule.matches(file.bytes));

  if (!format) {
    return {
      valid: false,
      error: type === 'IDENTITY'
        ? 'La identificación debe ser un PDF, JPG o PNG válido.'
        : 'El currículum debe ser un PDF, DOC o DOCX válido.',
    };
  }

  return { valid: true, extension: format.extension, mimeType: normalizedMime };
}

/** New object keys contain no original filename or other user-provided text. */
export function buildDocumentStoragePath(
  applicationId: string,
  type: UploadableDocumentType,
  filename: string,
  extension: string
): string {
  // Keep the existing call signature for compatibility; never persist filename.
  void filename;
  return `${applicationId}/${type.toLowerCase()}/${randomUUID()}${extension}`;
}

/**
 * Resolve the recruitment application owned by the current actor.
 * Never falls back to email: identity links are authoritative.
 */
export async function findOwnedApplicationId(
  actor: Pick<CurrentActor, 'role' | 'candidateId' | 'interpreterId'>
): Promise<string | null> {
  if (Number.isSafeInteger(actor.candidateId) && (actor.candidateId as number) > 0) {
    const application = await prisma.recruitmentApplication.findUnique({
      where: { candidateId: actor.candidateId as number },
      select: { id: true },
    });
    return application?.id ?? null;
  }

  if (actor.role === 'interpreter' && Number.isSafeInteger(actor.interpreterId) && (actor.interpreterId as number) > 0) {
    const application = await prisma.recruitmentApplication.findFirst({
      where: { hiredInterpreterId: actor.interpreterId as number },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    });
    return application?.id ?? null;
  }

  return null;
}

/** Require the latest identity to be approved and unambiguous. Never fall
 * back to an older approval, including when the newest upload was rejected.
 * A tie in creation time or another active identity requires manual review.
 */
export async function currentApprovedIdentityId(
  applicationId: string,
  db: Pick<Prisma.TransactionClient, 'recruitmentDocument'> = prisma,
): Promise<string | null> {
  const latest = await db.recruitmentDocument.findFirst({
    where: { applicationId, type: 'IDENTITY' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, status: true, createdAt: true },
  });
  if (!latest || latest.status !== 'APPROVED') return null;
  const conflict = await db.recruitmentDocument.findFirst({
    where: {
      applicationId, type: 'IDENTITY', id: { not: latest.id },
      OR: [{ status: { not: 'REJECTED' } }, { createdAt: { gte: latest.createdAt } }],
    },
    select: { id: true },
  });
  return conflict ? null : latest.id;
}

export async function hasApprovedIdentityDocument(applicationId: string): Promise<boolean> {
  return (await currentApprovedIdentityId(applicationId)) !== null;
}

/** Read only metadata scoped to the already authorized application and its
 * approved identity. This helper never contacts Storage.
 */
export async function approvedIdentityEvidence(
  applicationId: string,
  documentId: string,
  client: Pick<Prisma.TransactionClient, 'recruitmentDocument' | 'recruitmentEvent'> = prisma,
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

/** Fail closed if the bucket is absent, public, or its privacy cannot be verified.
 * Do not create or change a bucket from a candidate request. Provisioning is
 * an explicit operational prerequisite, and a cached check can become stale.
 */
export async function ensureDocumentBucket(): Promise<void> {
  const existing = await supabaseAdmin.storage.getBucket(RECRUITMENT_DOCUMENT_BUCKET);
  if (existing.error || !existing.data || existing.data.public !== false) {
    throw new Error('DOCUMENT_STORAGE_UNAVAILABLE');
  }
}

export async function uploadDocumentObject(
  path: string,
  bytes: Uint8Array,
  mimeType: string
): Promise<void> {
  await ensureDocumentBucket();
  const { error } = await supabaseAdmin.storage
    .from(RECRUITMENT_DOCUMENT_BUCKET)
    .upload(path, bytes, { contentType: mimeType, upsert: false });
  if (error) throw new Error('DOCUMENT_UPLOAD_FAILED');
}

export async function signDocumentPath(path: string): Promise<string | null> {
  try { await ensureDocumentBucket(); } catch { return null; }
  const { data, error } = await supabaseAdmin.storage
    .from(RECRUITMENT_DOCUMENT_BUCKET)
    .createSignedUrl(path, RECRUITMENT_DOCUMENT_SIGN_SECONDS);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

const MAX_VERIFIED_READS = 2;
let verifiedReads = 0;

/** Only for an already authorized document with a matching evidence digest.
 * Never return the temporary Storage URL to a caller. Read bounded bytes and
 * return exactly the verified snapshot, not a second fetch of the object.
 */
export async function readVerifiedDocumentBytes(
  path: string, size: number, sha256: string,
): Promise<ArrayBuffer | null> {
  if (!Number.isSafeInteger(size) || size <= 0 || size > RECRUITMENT_DOCUMENT_MAX_BYTES ||
      !/^[0-9a-f]{64}$/.test(sha256) || verifiedReads >= MAX_VERIFIED_READS) return null;
  verifiedReads++;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    // Use one abort signal for bucket metadata, signing and byte transfer.
    // Never share the scoped client or its signal with other admin operations.
    const storage = createAbortableAdminStorage(controller.signal);
    const bucket = await storage.getBucket(RECRUITMENT_DOCUMENT_BUCKET);
    if (controller.signal.aborted || bucket.error || bucket.data?.public !== false) return null;
    const signedResult = await storage.from(RECRUITMENT_DOCUMENT_BUCKET)
      .createSignedUrl(path, 30);
    const signed = signedResult.data?.signedUrl;
    if (signedResult.error || !signed || controller.signal.aborted) return null;
    const url = new URL(signed);
    const origin = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '');
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin.origin ||
        url.username || url.password || url.hash) return null;
    const response = await fetch(url, {
      cache: 'no-store', redirect: 'error', credentials: 'omit', signal: controller.signal,
    });
    // Acquire the reader even for an unsuccessful response so finally
    // cancels its body instead of leaving the connection consuming bytes.
    if (response.body) reader = response.body.getReader();
    if (response.status !== 200 || !reader) return null;
    const contentLength = response.headers.get('content-length');
    if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) !== size)) return null;
    const buffer = new ArrayBuffer(size);
    const bytes = new Uint8Array(buffer);
    const hash = createHash('sha256');
    let offset = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (controller.signal.aborted) return null;
      if (done) break;
      if (!value || value.byteLength > size - offset) return null;
      bytes.set(value, offset);
      hash.update(value);
      offset += value.byteLength;
    }
    if (offset !== size || hash.digest('hex') !== sha256) return null;
    return buffer;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (reader) void reader.cancel().catch(() => {});
    verifiedReads--;
  }
}
