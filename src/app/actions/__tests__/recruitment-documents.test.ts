import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  validateAction: vi.fn(),
  applicationFindUnique: vi.fn(),
  documentUpdateMany: vi.fn(),
  documentCreate: vi.fn(),
  documentFindUnique: vi.fn(),
  documentFindFirst: vi.fn(),
  documentFindMany: vi.fn(),
  eventCreate: vi.fn(),
  eventFindMany: vi.fn(),
  tx: null as unknown,
  getBucket: vi.fn(),
  upload: vi.fn(),
  signedUrl: vi.fn(),
  scan: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/recruitment/document-malware-scan', () => ({ scanRecruitmentDocument: m.scan }));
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
    recruitmentEvent: { create: m.eventCreate, findMany: m.eventFindMany },
    $transaction: vi.fn(async (cb: (client: unknown) => unknown) => cb(m.tx)),
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAbortableAdminStorage: () => ({
    getBucket: m.getBucket,
    from: () => ({ createSignedUrl: m.signedUrl }),
  }),
  supabaseAdmin: {
    storage: {
      getBucket: m.getBucket,
      createBucket: vi.fn(),
      from: () => ({ upload: m.upload, createSignedUrl: m.signedUrl }),
    },
  },
}));

import prisma from '@/lib/prisma';
import { GET as downloadDocument } from '@/app/api/recruitment/documents/[id]/download/route';
import { uploadRecruitmentDocumentAction, reviewRecruitmentDocumentAction, listCandidateDocumentsAction, listMyRecruitmentDocumentsAction } from '../recruitment-documents';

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
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'disabled');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://signed.example');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(100).fill(65))));
    m.eventFindMany.mockResolvedValue([]);
    m.scan.mockResolvedValue('not-required');
    m.getBucket.mockResolvedValue({ data: { id: 'recruitment-documents', public: false }, error: null });
    m.upload.mockResolvedValue({ error: null });
    m.signedUrl.mockResolvedValue({ data: { signedUrl: 'https://signed.example/doc' }, error: null });
    m.applicationFindUnique.mockResolvedValue({ id: 'app-1', candidateId: 7, status: 'APPLIED' });
    m.documentUpdateMany.mockResolvedValue({ count: 0 });
    m.documentFindMany.mockResolvedValue([]);
    m.documentFindFirst.mockResolvedValue(null);
    m.documentCreate.mockResolvedValue({ id: 'doc-1', status: 'UPLOADED' });
    m.documentFindUnique.mockResolvedValue({
      id: 'doc-1', applicationId: 'app-1', type: 'IDENTITY', status: 'UPLOADED', rejectionReason: null, application: { status: 'READY_FOR_ACTIVATION' },
    });
    m.eventCreate.mockResolvedValue({ id: 'event-1' });
    m.tx = {
      recruitmentApplication: { findUnique: m.applicationFindUnique },
      recruitmentDocument: { updateMany: m.documentUpdateMany, create: m.documentCreate, update: vi.fn() },
      recruitmentEvent: { create: m.eventCreate, findMany: m.eventFindMany },
    };
    (prisma.$transaction as any).mockImplementation(async (cb: (client: unknown) => unknown) => cb(m.tx));
  });

  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  const binding = {
    id: 'doc-evidence', applicationId: 'app-1', type: 'IDENTITY',
    status: 'UPLOADED', rejectionReason: null, size: 100,
    mimeType: 'application/pdf', storagePath: 'app-1/identity/synthetic.pdf',
    createdAt: new Date('2026-01-01T00:00:02Z'), reviewedAt: null,
    application: { status: 'APPLIED' },
  };
  function evidence(overrides: Record<string, unknown> = {}) {
    return {
      actorType: 'candidate', fromStatus: 'APPLIED', toStatus: 'APPLIED',
      createdAt: new Date('2026-01-01T00:00:02Z'),
      metadata: {
        documentId: binding.id, documentType: binding.type,
        scanEvidence: {
          version: 1, verdict: 'clean', engine: 'clamd', sha256: createHash('sha256').update(new Uint8Array(100).fill(65)).digest('hex'),
          objectKeySha256: createHash('sha256').update(binding.storagePath, 'utf8').digest('hex'),
          checkedAt: '2026-01-01T00:00:01.000Z', size: binding.size, mimeType: binding.mimeType,
          ...overrides,
        },
      },
    };
  }

  it.each([
    ['absent', []],
    ['not scanned', [evidence({ verdict: 'not-scanned' })]],
    ['wrong path', [evidence({ objectKeySha256: 'b'.repeat(64) })]],
    ['wrong size', [evidence({ size: 101 })]],
    ['wrong MIME', [evidence({ mimeType: 'image/png' })]],
    ['malformed digest', [evidence({ sha256: 'bad' })]],
    ['unsupported version', [evidence({ version: 2 })]],
    ['ambiguous', [evidence(), evidence()]],
    ['future check', [evidence({ checkedAt: '2099-01-01T00:00:00.000Z' })]],
  ])('withholds links and new approval for %s evidence in required mode', async (_label, events) => {
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'required');
    m.validateAction.mockResolvedValue({ user: adminActor, profile: adminActor });
    m.documentFindMany.mockResolvedValueOnce([binding]);
    m.documentFindUnique.mockResolvedValueOnce(binding);
    m.eventFindMany.mockResolvedValue(events);
    expect(await listCandidateDocumentsAction(7)).toMatchObject({
      success: true, data: { documents: [{ id: binding.id, downloadUrl: null, securityReview: 'blocked' }] },
    });
    expect(await reviewRecruitmentDocumentAction({ documentId: binding.id, decision: 'APPROVED' })).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    expect(m.signedUrl).not.toHaveBeenCalled();
    expect(m.documentUpdateMany).not.toHaveBeenCalled();
    expect(m.eventCreate).not.toHaveBeenCalled();
  });

  it('requires a matching application-scoped event, keeps hashes private and preserves metadata guard on approval', async () => {
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'required');
    m.validateAction.mockResolvedValue({ user: adminActor, profile: adminActor });
    m.documentFindMany.mockResolvedValueOnce([binding]);
    m.documentFindUnique.mockResolvedValueOnce(binding);
    m.eventFindMany.mockResolvedValue([evidence()]);
    m.documentUpdateMany.mockResolvedValueOnce({ count: 1 });
    const list = await listCandidateDocumentsAction(7);
    expect(list).toMatchObject({ success: true, data: { documents: [{ id: binding.id, securityReview: 'evidence-recorded', downloadUrl: '/api/recruitment/documents/doc-evidence/download' }] } });
    expect(JSON.stringify(list)).not.toContain('sha256');
    expect(JSON.stringify(list)).not.toContain(binding.storagePath);
    expect(m.signedUrl).not.toHaveBeenCalled();
    expect(await reviewRecruitmentDocumentAction({ documentId: binding.id, decision: 'APPROVED' })).toMatchObject({ success: true });
    expect(m.eventFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { applicationId: binding.applicationId, eventType: 'DOCUMENT_UPLOADED', metadata: { path: ['documentId'], equals: binding.id } },
      take: 2,
    }));
    expect(m.documentUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      storagePath: binding.storagePath, mimeType: binding.mimeType, size: binding.size,
    }) }));
  });

  it('delivers verified bytes as an attachment without exposing the Storage URL', async () => {
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'required');
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    m.documentFindUnique.mockResolvedValueOnce(binding);
    m.eventFindMany.mockResolvedValue([evidence()]);
    const response = await downloadDocument(new Request('https://app.example/api/recruitment/documents/doc-evidence/download'), { params: Promise.resolve({ id: binding.id }) });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="identificacion.pdf"');
    expect(response.headers.get('location')).toBeNull();
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(100).fill(65));
  });

  it('does not access Storage for another application or explicit authorization', async () => {
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'required');
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    m.documentFindUnique.mockResolvedValueOnce({ ...binding, applicationId: 'different-app' });
    const url = 'https://app.example/api/recruitment/documents/doc-evidence/download';
    const params = { params: Promise.resolve({ id: binding.id }) };
    expect((await downloadDocument(new Request(url, { headers: { authorization: 'Bearer synthetic' } }), params)).status).toBe(401);
    expect((await downloadDocument(new Request(url), params)).status).toBe(404);
    expect(m.eventFindMany).not.toHaveBeenCalled();
    expect(m.signedUrl).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([99, 101, 100])('blocks altered or wrong-length bytes (%s) in download and approval', async length => {
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'required');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(length).fill(66))));
    m.validateAction.mockResolvedValue({ user: adminActor, profile: adminActor });
    m.documentFindUnique.mockResolvedValue(binding);
    m.eventFindMany.mockResolvedValue([evidence()]);
    const response = await downloadDocument(new Request('https://app.example/api/recruitment/documents/doc-evidence/download'), { params: Promise.resolve({ id: binding.id }) });
    expect(response.status).toBe(409);
    expect(response.headers.get('content-disposition')).toBeNull();
    expect(await reviewRecruitmentDocumentAction({ documentId: binding.id, decision: 'APPROVED' })).toMatchObject({ success: false });
    expect(m.documentUpdateMany).not.toHaveBeenCalled();
    expect(m.eventCreate).not.toHaveBeenCalled();
  });

  it('rejects signed URLs outside configured origin before fetching', async () => {
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'required');
    m.validateAction.mockResolvedValue({ user: adminActor, profile: adminActor });
    m.documentFindUnique.mockResolvedValueOnce(binding);
    m.eventFindMany.mockResolvedValue([evidence()]);
    m.signedUrl.mockResolvedValueOnce({ data: { signedUrl: 'https://untrusted.example/doc' }, error: null });
    const response = await downloadDocument(new Request('https://app.example/api/recruitment/documents/doc-evidence/download'), { params: Promise.resolve({ id: binding.id }) });
    expect(response.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed on invalid configuration and truncated history', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    m.documentFindMany.mockResolvedValue([binding]);
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'typo');
    expect(await listMyRecruitmentDocumentsAction('IDENTITY')).toMatchObject({ success: true, data: { documents: [{ downloadUrl: null, securityReview: 'blocked' }] } });
    expect(m.eventFindMany).not.toHaveBeenCalled();
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'required');
    m.eventFindMany.mockResolvedValueOnce(Array.from({ length: 501 }, () => evidence()));
    expect(await listMyRecruitmentDocumentsAction('IDENTITY')).toMatchObject({ success: true, data: { documents: [{ downloadUrl: null, securityReview: 'blocked' }] } });
    expect(m.signedUrl).not.toHaveBeenCalled();
  });

  it('lets a candidate upload a CV and supersedes the previous file', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    const result = await uploadRecruitmentDocumentAction(pdfForm('CV'));
    expect(result).toMatchObject({ success: true, data: { id: 'doc-1', type: 'CV', status: 'UPLOADED' } });
    expect(m.documentUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ applicationId: 'app-1', type: 'CV' }) }));
    expect(m.upload).toHaveBeenCalledOnce();
    expect(m.eventCreate).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({
        applicationId: 'app-1', eventType: 'DOCUMENT_UPLOADED', actorType: 'candidate', actorId: candidateActor.userId,
        fromStatus: 'APPLIED', toStatus: 'APPLIED',
        metadata: expect.objectContaining({
          documentId: 'doc-1', documentType: 'CV',
          scanEvidence: expect.objectContaining({ version: 1, verdict: 'not-scanned', engine: null, sha256: null, checkedAt: null }),
        }),
      }),
    });
  });

  it.each(['blocked','unavailable'])('does not write or replace documents for a scanner verdict %s', async verdict => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    m.scan.mockResolvedValueOnce(verdict);
    const result = await uploadRecruitmentDocumentAction(pdfForm('IDENTITY'));
    expect(result).toMatchObject({ success: false, code: verdict === 'blocked' ? 'VALIDATION_ERROR' : 'SERVICE_UNAVAILABLE' });
    expect(m.scan).toHaveBeenCalledTimes(1);
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.documentUpdateMany).not.toHaveBeenCalled();
    expect(m.documentCreate).not.toHaveBeenCalled();
    expect(m.eventCreate).not.toHaveBeenCalled();
  });

  it('stores the same scanned bytes only after a clean verdict', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    m.scan.mockResolvedValueOnce('clean');
    expect(await uploadRecruitmentDocumentAction(pdfForm('CV'))).toMatchObject({ success: true });
    expect(m.scan.mock.calls[0][0]).toBe(m.upload.mock.calls[0][1]);
    expect(m.scan.mock.invocationCallOrder[0]).toBeLessThan(m.upload.mock.invocationCallOrder[0]);
    const [path, bytes] = m.upload.mock.calls[0];
    expect(m.eventCreate).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({
        eventType: 'DOCUMENT_UPLOADED', fromStatus: 'APPLIED', toStatus: 'APPLIED',
        metadata: {
          documentId: 'doc-1', documentType: 'CV',
          scanEvidence: {
            version: 1, verdict: 'clean', engine: 'clamd',
            sha256: createHash('sha256').update(bytes).digest('hex'),
            objectKeySha256: createHash('sha256').update(path, 'utf8').digest('hex'),
            checkedAt: expect.any(String), size: bytes.byteLength, mimeType: 'application/pdf',
          },
        },
      }),
    });
    expect(m.documentCreate.mock.invocationCallOrder[0]).toBeLessThan(m.eventCreate.mock.invocationCallOrder[0]);
    expect(JSON.stringify(m.eventCreate.mock.calls)).not.toContain(path);
    expect(JSON.stringify(m.eventCreate.mock.calls)).not.toContain('hoja de vida');
  });

  it('does not report success if the transactional upload evidence cannot be recorded', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    m.scan.mockResolvedValueOnce('clean');
    m.eventCreate.mockRejectedValueOnce(new Error('Synthetic audit failure'));
    expect(await uploadRecruitmentDocumentAction(pdfForm('CV'))).toMatchObject({ success: false, code: 'SERVICE_UNAVAILABLE' });
    expect(m.documentCreate).toHaveBeenCalledOnce();
    expect(m.eventCreate).toHaveBeenCalledOnce();
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
  });

  it('does not create evidence after a failed Storage write', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    m.scan.mockResolvedValueOnce('clean');
    m.upload.mockResolvedValueOnce({ error: new Error('Synthetic upload failure') });
    expect(await uploadRecruitmentDocumentAction(pdfForm('CV'))).toMatchObject({ success: false, code: 'SERVICE_UNAVAILABLE' });
    expect(m.documentCreate).not.toHaveBeenCalled();
    expect(m.eventCreate).not.toHaveBeenCalled();
  });

  it('does not send unauthorized or terminal application files to the scanner', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    m.applicationFindUnique.mockResolvedValue({ id: 'app-1', candidateId: 7, status: 'REJECTED' });
    expect(await uploadRecruitmentDocumentAction(pdfForm('CV'))).toMatchObject({ success: false });
    expect(m.scan).not.toHaveBeenCalled();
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

  it('accepts a candidate identity PDF only for the owned active application', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    const result = await uploadRecruitmentDocumentAction(pdfForm('IDENTITY'));
    expect(result).toMatchObject({ success: true, data: { type: 'IDENTITY', status: 'UPLOADED' } });
    expect(m.documentCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ applicationId: 'app-1', status: 'UPLOADED' }) }));
    expect(m.upload).toHaveBeenCalledOnce();
  });

  it('rejects a candidate image instead of a combined PDF', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    const form = new FormData();
    form.set('type', 'IDENTITY');
    form.set('file', new File([new Uint8Array([255,216,255,224])], 'synthetic.jpg', { type: 'image/jpeg' }));
    expect(await uploadRecruitmentDocumentAction(form)).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
    expect(m.upload).not.toHaveBeenCalled();
  });

  it.each(['HIRED','REJECTED','WITHDRAWN','EXPIRED'])('denies candidate uploads for terminal status %s', async status => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    m.applicationFindUnique.mockResolvedValue({ id: 'app-1', candidateId: 7, status });
    expect(await uploadRecruitmentDocumentAction(pdfForm('IDENTITY'))).toMatchObject({ success: false, code: 'UNAUTHORIZED' });
    expect(m.upload).not.toHaveBeenCalled();
  });

  it('rejects a replaced document and does not emit a new approval event', async () => {
    m.validateAction.mockResolvedValue({ user: adminActor, profile: adminActor });
    m.documentFindUnique.mockResolvedValueOnce({ id: 'doc-1', applicationId: 'app-1', type: 'IDENTITY', status: 'REJECTED', rejectionReason: 'Reemplazado por una carga más reciente', application: { status: 'APPLIED' } });
    expect(await reviewRecruitmentDocumentAction({ documentId: 'doc-1', decision: 'APPROVED' })).toMatchObject({ success: false });
    expect(m.documentUpdateMany).not.toHaveBeenCalled();
    expect(m.eventCreate).not.toHaveBeenCalled();
  });

  it('requires a new upload rather than reapproving a previously rejected file', async () => {
    m.validateAction.mockResolvedValue({ user: adminActor, profile: adminActor });
    m.documentFindUnique.mockResolvedValueOnce({ id: 'doc-1', applicationId: 'app-1', type: 'IDENTITY', status: 'REJECTED', rejectionReason: 'Synthetic unreadable document', application: { status: 'APPLIED' } });
    expect(await reviewRecruitmentDocumentAction({ documentId: 'doc-1', decision: 'APPROVED' })).toMatchObject({ success: false });
    expect(m.documentUpdateMany).not.toHaveBeenCalled();
  });

  it('does not emit approval when a concurrent review or replacement changes the row', async () => {
    m.validateAction.mockResolvedValue({ user: adminActor, profile: adminActor });
    m.documentUpdateMany.mockResolvedValueOnce({ count: 0 });
    expect(await reviewRecruitmentDocumentAction({ documentId: 'doc-1', decision: 'APPROVED' })).toMatchObject({ success: false });
    expect(m.eventCreate).not.toHaveBeenCalled();
  });

  it('requires an admin to approve an identity document', async () => {
    m.validateAction.mockResolvedValue({ user: adminActor, profile: adminActor });
    m.documentUpdateMany.mockResolvedValueOnce({ count: 1 });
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

  it('limits a candidate panel to the latest requested document type before signing', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    m.documentFindMany.mockResolvedValueOnce([{
      id: 'doc-1', type: 'CV', status: 'UPLOADED', mimeType: 'application/pdf', size: 100,
      createdAt: new Date('2026-01-01T00:00:00Z'), reviewedAt: null, rejectionReason: null, storagePath: 'app-1/cv/synthetic.pdf',
    }]);
    expect(await listMyRecruitmentDocumentsAction('CV')).toMatchObject({
      success: true, data: { documents: [{ id: 'doc-1', type: 'CV' }], identityApproved: false },
    });
    expect(m.documentFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { applicationId: 'app-1', type: 'CV' }, take: 1,
    }));
    expect(m.signedUrl).toHaveBeenCalledTimes(1);
    expect(m.eventFindMany).not.toHaveBeenCalled();
  });

  it('rejects unsupported filters and admin calls to the self-service document list', async () => {
    m.validateAction.mockResolvedValue({ user: candidateActor, profile: candidateActor });
    expect(await listMyRecruitmentDocumentsAction('CONTRACT' as never)).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
    m.validateAction.mockResolvedValue({ user: adminActor, profile: adminActor });
    expect(await listMyRecruitmentDocumentsAction('CV')).toMatchObject({ success: false, code: 'UNAUTHORIZED' });
    expect(m.applicationFindUnique).not.toHaveBeenCalled();
    expect(m.documentFindMany).not.toHaveBeenCalled();
    expect(m.signedUrl).not.toHaveBeenCalled();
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
