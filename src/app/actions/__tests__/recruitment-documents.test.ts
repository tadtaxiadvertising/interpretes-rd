import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  validateAction: vi.fn(),
  applicationFindUnique: vi.fn(),
  documentUpdateMany: vi.fn(),
  documentCreate: vi.fn(),
  documentFindUnique: vi.fn(),
  documentFindFirst: vi.fn(),
  documentFindMany: vi.fn(),
  eventCreate: vi.fn(),
  tx: null as unknown,
  getBucket: vi.fn(),
  upload: vi.fn(),
  signedUrl: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/actions', () => ({ validateAction: m.validateAction }));
vi.mock('@/lib/prisma', () => ({
  default: {
    recruitmentApplication: { findUnique: m.applicationFindUnique, findFirst: vi.fn() },
    recruitmentDocument: {
      updateMany: m.documentUpdateMany,
      create: m.documentCreate,
      findUnique: m.documentFindUnique,
      findFirst: m.documentFindFirst,
      findMany: m.documentFindMany,
    },
    recruitmentEvent: { create: m.eventCreate },
    $transaction: vi.fn(async (cb: (client: unknown) => unknown) => cb(m.tx)),
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    storage: {
      getBucket: m.getBucket,
      createBucket: vi.fn(),
      from: () => ({ upload: m.upload, createSignedUrl: m.signedUrl }),
    },
  },
}));

import prisma from '@/lib/prisma';
import { uploadRecruitmentDocumentAction, reviewRecruitmentDocumentAction, listCandidateDocumentsAction } from '../recruitment-documents';

const candidateActor = {
  provider: 'supabase', userId: 'user-1', email: 'candidate@example.test', role: 'candidate' as const,
  candidateId: 7, interpreterId: null, profileId: 'user-1',
};
const adminActor = { ...candidateActor, role: 'admin' as const };

function pdfForm(type: string) {
  const form = new FormData();
  const bytes = new TextEncoder().encode('%PDF-1.7\ncv');
  form.set('type', type);
  form.set('file', new File([bytes], 'hoja de vida.pdf', { type: 'application/pdf' }));
  return form;
}

describe('recruitment document actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.getBucket.mockResolvedValue({ data: { id: 'recruitment-documents', public: false }, error: null });
    m.upload.mockResolvedValue({ error: null });
    m.signedUrl.mockResolvedValue({ data: { signedUrl: 'https://signed.example/doc' }, error: null });
    m.applicationFindUnique.mockResolvedValue({ id: 'app-1' });
    m.documentUpdateMany.mockResolvedValue({ count: 0 });
    m.documentCreate.mockResolvedValue({ id: 'doc-1', status: 'UPLOADED' });
    m.documentFindUnique.mockResolvedValue({
      id: 'doc-1', applicationId: 'app-1', type: 'IDENTITY', status: 'UPLOADED', application: { status: 'READY_FOR_ACTIVATION' },
    });
    m.eventCreate.mockResolvedValue({ id: 'event-1' });
    m.tx = {
      recruitmentDocument: { updateMany: m.documentUpdateMany, create: m.documentCreate, update: vi.fn() },
      recruitmentEvent: { create: m.eventCreate },
    };
    (prisma.$transaction as any).mockImplementation(async (cb: (client: unknown) => unknown) => cb(m.tx));
  });

  it('lets a candidate upload a CV and supersedes the previous file', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    const result = await uploadRecruitmentDocumentAction(pdfForm('CV'));
    expect(result).toMatchObject({ success: true, data: { id: 'doc-1', type: 'CV', status: 'UPLOADED' } });
    expect(m.documentUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ applicationId: 'app-1', type: 'CV' }) }));
    expect(m.upload).toHaveBeenCalledOnce();
  });

  it.each([
    { data: { id: 'recruitment-documents', public: true }, error: null },
    { data: null, error: new Error('Synthetic storage lookup failure') },
    { data: { id: 'recruitment-documents' }, error: null },
  ])('fails closed before uploading when bucket privacy is not verified: %j', async bucket => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    m.getBucket.mockResolvedValueOnce(bucket);
    const result = await uploadRecruitmentDocumentAction(pdfForm('CV'));
    expect(result).toMatchObject({ success: false, code: 'SERVICE_UNAVAILABLE' });
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.documentCreate).not.toHaveBeenCalled();
  });

  it('does not sign a link if the bucket becomes public', async () => {
    const { signDocumentPath } = await import('@/lib/recruitment/documents');
    m.getBucket.mockResolvedValueOnce({ data: { id: 'recruitment-documents', public: true }, error: null });
    expect(await signDocumentPath('synthetic/cv/test.pdf')).toBeNull();
    expect(m.signedUrl).not.toHaveBeenCalled();
  });

  it('does not let an interpreter upload a candidate CV', async () => {
    m.validateAction.mockResolvedValue({ user: { ...candidateActor, role: 'interpreter' }, profile: candidateActor });
    const result = await uploadRecruitmentDocumentAction(pdfForm('CV'));
    expect(result).toMatchObject({ success: false, code: 'UNAUTHORIZED' });
    expect(m.upload).not.toHaveBeenCalled();
  });

  it('requires an admin to approve an identity document', async () => {
    m.validateAction.mockResolvedValue({ user: adminActor, profile: adminActor });
    const result = await reviewRecruitmentDocumentAction({ documentId: 'doc-1', decision: 'APPROVED' });
    expect(result).toMatchObject({ success: true, data: { id: 'doc-1', status: 'APPROVED' } });
    expect(m.eventCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        eventType: 'DOCUMENT_APPROVED',
        metadata: expect.objectContaining({ documentType: 'IDENTITY' }),
      }),
    }));
  });

  it('rejects review attempts from non-admin accounts', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    const result = await reviewRecruitmentDocumentAction({ documentId: 'doc-1', decision: 'APPROVED' });
    expect(result).toMatchObject({ success: false, code: 'UNAUTHORIZED' });
    expect(m.documentFindUnique).not.toHaveBeenCalled();
  });

  it('does not expose another candidate documents to non-admin accounts', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    const result = await listCandidateDocumentsAction(7);
    expect(result).toMatchObject({ success: false, code: 'UNAUTHORIZED' });
    expect(m.applicationFindUnique).not.toHaveBeenCalled();
  });

  it('does not allow approval without a rejection reason when rejecting', async () => {
    m.validateAction.mockResolvedValue({ user: adminActor, profile: adminActor });
    const result = await reviewRecruitmentDocumentAction({ documentId: 'doc-1', decision: 'REJECTED' });
    expect(result).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
    expect(m.documentFindUnique).not.toHaveBeenCalled();
  });
});
