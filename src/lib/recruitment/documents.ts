import { randomUUID } from 'node:crypto';
import type { CurrentActor } from '@/lib/auth/current-actor';
import prisma from '@/lib/prisma';
import { supabaseAdmin } from '@/lib/supabase/admin';
import type { RecruitmentDocumentType } from '@/lib/prisma-types';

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

/** Build an unguessable object key without trusting the client filename. */
export function buildDocumentStoragePath(
  applicationId: string,
  type: UploadableDocumentType,
  filename: string,
  extension: string
): string {
  const base = filename
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 60) ?? '';
  const safeBase = base || type.toLowerCase();
  return `${applicationId}/${type.toLowerCase()}/${randomUUID()}-${safeBase}${extension}`;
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

export async function hasApprovedIdentityDocument(applicationId: string): Promise<boolean> {
  const document = await prisma.recruitmentDocument.findFirst({
    where: { applicationId, type: 'IDENTITY', status: 'APPROVED' },
    select: { id: true },
  });
  return !!document;
}

let bucketReady: Promise<void> | null = null;

/** The document bucket must be private; create it once when it is missing. */
export async function ensureDocumentBucket(): Promise<void> {
  if (!bucketReady) {
    bucketReady = (async () => {
      const storage = supabaseAdmin.storage;
      const existing = await storage.getBucket(RECRUITMENT_DOCUMENT_BUCKET);
      if (existing.data && !existing.error) return;

      const created = await storage.createBucket(RECRUITMENT_DOCUMENT_BUCKET, {
        public: false,
        fileSizeLimit: RECRUITMENT_DOCUMENT_MAX_BYTES,
        allowedMimeTypes: [
          'application/pdf',
          'image/png',
          'image/jpeg',
          'application/msword',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ],
      });
      if (created.error) throw new Error('DOCUMENT_STORAGE_UNAVAILABLE');
    })().catch((error) => {
      bucketReady = null;
      throw error;
    });
  }
  return bucketReady;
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
  const { data, error } = await supabaseAdmin.storage
    .from(RECRUITMENT_DOCUMENT_BUCKET)
    .createSignedUrl(path, RECRUITMENT_DOCUMENT_SIGN_SECONDS);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}
