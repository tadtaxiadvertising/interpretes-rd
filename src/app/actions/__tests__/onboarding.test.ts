import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { acceptTerms, saveBankingDetails, completeOnboarding, getOnboardingStatus } from '../onboarding';

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers({ 'user-agent': 'vitest' })),
}));

vi.mock('@/lib/auth/actions', () => ({
  validateAction: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  default: {
    userProfile: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    interpreter: { findUnique: vi.fn(), update: vi.fn() },
    legalAgreementVersion: { findFirst: vi.fn() },
    legalAgreementAcceptance: { findFirst: vi.fn(), create: vi.fn() },
    recruitmentApplication: { findUnique: vi.fn(), findFirst: vi.fn() },
    recruitmentDocument: { findFirst: vi.fn() },
    recruitmentEvent: { findMany: vi.fn() },
    $transaction: vi.fn((cb) => cb({
      userProfile: { update: vi.fn(), findUnique: vi.fn() },
      interpreter: { update: vi.fn(), findUnique: vi.fn() },
      legalAgreementVersion: { findFirst: vi.fn().mockResolvedValue({ id: 'agreement-1', version: '2026-10-01', content: 'abc', contentHash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }) },
      legalAgreementAcceptance: { findFirst: vi.fn().mockResolvedValue({ id: 'acceptance-1', contentHash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }), create: vi.fn() },
    })),
  },
}));

vi.mock('@/lib/cache/revalidate-interpreter', () => ({
  revalidateInterpreterProfileRecords: vi.fn(),
}));

vi.mock('@/lib/recruitment/documents', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/recruitment/documents')>(),
  readVerifiedDocumentBytes: vi.fn(),
}));

import { readVerifiedDocumentBytes } from '@/lib/recruitment/documents';
import { validateAction } from '@/lib/auth/actions';
import prisma from '@/lib/prisma';
import { revalidateInterpreterProfileRecords } from '@/lib/cache/revalidate-interpreter';

describe('Onboarding Actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'disabled');
    vi.mocked(readVerifiedDocumentBytes).mockReset();
    vi.mocked(prisma.recruitmentEvent.findMany).mockResolvedValue([]);
    (prisma.legalAgreementVersion.findFirst as any).mockResolvedValue({
      id: 'agreement-1', version: '2026-10-01', content: 'abc',
      contentHash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    });
    (prisma.legalAgreementAcceptance.findFirst as any).mockResolvedValue({
      id: 'acceptance-1', contentHash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    });
    (prisma.recruitmentApplication.findUnique as any).mockResolvedValue({ id: 'app-1' });
    (prisma.recruitmentApplication.findFirst as any).mockResolvedValue({ id: 'app-1' });
    (prisma.recruitmentDocument.findFirst as any).mockResolvedValue(null);
  });

  afterEach(() => vi.unstubAllEnvs());

  const mockAuthUser = {
    provider: 'supabase' as const,
    userId: 'user-123',
    email: 'test@test.com',
    role: 'interpreter' as const,
    interpreterId: 42,
    profileId: 'user-123',
  };

  const mockAuthResult = {
    user: mockAuthUser,
    profile: {
      id: 'user-123',
      role: 'interpreter',
      interpreterId: 42,
      email: 'test@test.com',
      onboardingComplete: false,
    },
  };

  describe('acceptTerms', () => {
    it('allows an active interpreter to accept a newly published agreement version', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({ onboardingComplete: true });

      const result = await acceptTerms('agreement-1');

      expect(result.success).toBe(true);
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('treats a concurrent duplicate acceptance as success when the same version is already accepted', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({ onboardingComplete: false });
      (prisma.legalAgreementVersion.findFirst as any).mockResolvedValue({
        id: 'agreement-1',
        version: '2026-10-01',
        content: 'abc',
        contentHash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      });
      (prisma.legalAgreementAcceptance.findFirst as any).mockResolvedValue({
        id: 'acceptance-existing',
        contentHash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      });
      (prisma.$transaction as any).mockRejectedValue({ code: 'P2002', meta: { target: 'legal_acceptance_user_version_unique' } });

      const result = await acceptTerms('agreement-1');

      expect(result).toMatchObject({ success: true });
      expect(revalidateInterpreterProfileRecords).toHaveBeenCalled();
    });

    it('records terms acceptance (with version) for Supabase user', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({ onboardingComplete: false });
      const profileUpdate = vi.fn().mockResolvedValue({ interpreterId: null });
      (prisma.$transaction as any).mockImplementation(async (cb: any) =>
        cb({
          userProfile: { update: profileUpdate },
          interpreter: { findUnique: vi.fn(), update: vi.fn() },
          legalAgreementVersion: { findFirst: vi.fn().mockResolvedValue({ id: 'agreement-1', version: '2026-10-01', content: 'abc', contentHash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }) },
          legalAgreementAcceptance: { findFirst: vi.fn().mockResolvedValue({ id: 'acceptance-1', contentHash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }), create: vi.fn() },
        })
      );

      const result = await acceptTerms('agreement-1');

      expect(result.success).toBe(true);
      expect(profileUpdate).toHaveBeenCalledWith({
        where: { id: 'user-123' },
        data: expect.objectContaining({
          termsAcceptedAt: expect.any(Date),
          signatureDate: expect.any(Date),
        }),
        select: { interpreterId: true },
      });
    });
  });

  describe('saveBankingDetails', () => {
    it('rejects if onboarding already complete', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({ onboardingComplete: true });

      const result = await saveBankingDetails({
        bankName: 'Banco Popular',
        bankAccount: '1234567890',
        bankAccountType: 'Ahorro',
        bankCedula: '001-1234567-8',
      });

      expect(result.success).toBe(false);
      expect(result.code).toBe('CONFLICT');
    });

    it('validates banking data', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({ onboardingComplete: false });

      const result = await saveBankingDetails({
        bankName: '',
        bankAccount: '123',
        bankAccountType: 'Invalid',
        bankCedula: 'invalid',
      });

      expect(result.success).toBe(false);
      expect(result.code).toBe('VALIDATION_ERROR');
    });

    it('saves banking details in transaction for Supabase user', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({ onboardingComplete: false });
      (prisma.$transaction as any).mockImplementation(async (cb: any) => {
        const tx = {
          userProfile: { update: vi.fn().mockResolvedValue({ interpreterId: 42 }) },
          interpreter: { update: vi.fn().mockResolvedValue({ id: 42 }) },
        };
        return cb(tx);
      });

      const result = await saveBankingDetails({
        bankName: 'Banco Popular',
        bankAccount: '1234567890',
        bankAccountType: 'Ahorro',
        bankCedula: '001-1234567-8',
      });

      expect(result.success).toBe(true);
      expect(prisma.$transaction).toHaveBeenCalled();
    });
  });

  describe('completeOnboarding', () => {
    const profileReady = { interpreterId: 42, role: 'interpreter', onboardingComplete: false,
      bankName: 'Banco Popular', bankAccount: '1234567890', bankAccountType: 'Ahorro', bankCedula: '001-1234567-8' };
    const interpreterReady = { documentosCompleto: false, banco: 'Banco Popular', cuentaPago: '1234567890',
      tipoCuenta: 'Ahorro', cedulaRnc: '001-1234567-8' };
    const hiredLookup = () => ({ findFirst: vi.fn().mockResolvedValue({ id: 'app-1' }) });

    it.each(['admin', 'candidate'])('denies completion to authenticated %s before reading data', async role => {
      (validateAction as any).mockResolvedValue({ ...mockAuthResult, user: { ...mockAuthUser, role } });
      expect(await completeOnboarding()).toMatchObject({ success: false, code: 'UNAUTHORIZED' });
      expect(validateAction).toHaveBeenCalledWith('interpreter');
      expect(prisma.userProfile.findUnique).not.toHaveBeenCalled();
      expect(prisma.recruitmentApplication.findFirst).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each([null, 0, -1])('denies activation without a positive interpreter ID (%s)', async interpreterId => {
      (validateAction as any).mockResolvedValue({ ...mockAuthResult, user: { ...mockAuthUser, interpreterId } });
      expect(await completeOnboarding()).toMatchObject({ success: false, code: 'UNAUTHORIZED' });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects a mismatched canonical profile before accessing recruitment data', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({ ...profileReady, interpreterId: 99 });
      expect(await completeOnboarding()).toMatchObject({ success: false, code: 'UNAUTHORIZED' });
      expect(prisma.recruitmentApplication.findFirst).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('requires a hired application bound to both candidate and interpreter when available', async () => {
      (validateAction as any).mockResolvedValue({ ...mockAuthResult, user: { ...mockAuthUser, candidateId: 7 } });
      (prisma.userProfile.findUnique as any).mockResolvedValue(profileReady);
      (prisma.recruitmentApplication.findFirst as any).mockResolvedValueOnce(null);
      expect(await completeOnboarding()).toMatchObject({ success: false, code: 'BAD_REQUEST' });
      expect(prisma.recruitmentApplication.findFirst).toHaveBeenCalledWith({
        where: { hiredInterpreterId: 42, candidateId: 7, status: 'HIRED' }, select: { id: true },
      });
      expect(prisma.recruitmentDocument.findFirst).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
    it('rejects if onboarding already complete', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({ onboardingComplete: true });

      const result = await completeOnboarding();

      expect(result.success).toBe(false);
      expect(result.code).toBe('CONFLICT');
    });

    it('rejects completion when terms or banking are missing', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.legalAgreementAcceptance.findFirst as any).mockResolvedValue(null);
      (prisma.userProfile.findUnique as any).mockResolvedValue({
        onboardingComplete: false, interpreterId: 42, role: 'interpreter',
        termsAcceptedAt: null,
        bankName: null,
        bankAccount: null,
        bankAccountType: null,
        bankCedula: null,
      });

      const result = await completeOnboarding();

      expect(result.success).toBe(false);
      expect(result.code).toBe('BAD_REQUEST');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects completion when the identity document is not approved', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({
        onboardingComplete: false, interpreterId: 42, role: 'interpreter',
        termsAcceptedAt: new Date(),
        bankName: 'Banco Popular',
        bankAccount: '1234567890',
        bankAccountType: 'Ahorro',
        bankCedula: '001-1234567-8',
      });
      (prisma.recruitmentDocument.findFirst as any).mockResolvedValue(null);

      const result = await completeOnboarding();

      expect(result.success).toBe(false);
      expect(result.code).toBe('BAD_REQUEST');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('blocks activation if the approval changed after the first check', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({
        onboardingComplete: false, interpreterId: 42, role: 'interpreter', bankName: 'Banco Popular', bankAccount: '1234567890',
        bankAccountType: 'Ahorro', bankCedula: '001-1234567-8',
      });
      const approved = { id: 'document-1', status: 'APPROVED', createdAt: new Date('2026-01-01T00:00:00Z') };
      (prisma.recruitmentDocument.findFirst as any).mockResolvedValueOnce(approved).mockResolvedValueOnce(null);
      const update = vi.fn();
      (prisma.$transaction as any).mockImplementationOnce(async (cb: any) => cb({
        recruitmentApplication: hiredLookup(),
        recruitmentDocument: { findFirst: vi.fn().mockResolvedValueOnce({ ...approved, id: 'new-document', status: 'UPLOADED' }) },
        userProfile: { update }, interpreter: { update },
      }));
      expect(await completeOnboarding()).toMatchObject({ success: false, code: 'CONFLICT' });
      expect(update).not.toHaveBeenCalled();
      expect(revalidateInterpreterProfileRecords).not.toHaveBeenCalled();
    });

    it('rejects a serializable conflict without reporting activation success', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({
        onboardingComplete: false, interpreterId: 42, role: 'interpreter', bankName: 'Banco Popular', bankAccount: '1234567890',
        bankAccountType: 'Ahorro', bankCedula: '001-1234567-8',
      });
      (prisma.recruitmentDocument.findFirst as any).mockResolvedValueOnce({ id: 'document-1', status: 'APPROVED', createdAt: new Date() }).mockResolvedValueOnce(null);
      (prisma.$transaction as any).mockRejectedValueOnce({ code: 'P2034' });
      expect(await completeOnboarding()).toMatchObject({ success: false, code: 'CONFLICT' });
      expect(revalidateInterpreterProfileRecords).not.toHaveBeenCalled();
    });

    const binding = {
      id: 'document-1', type: 'IDENTITY', status: 'APPROVED',
      createdAt: new Date('2026-01-01T00:00:02Z'),
      storagePath: 'app-1/identity/fixture.pdf', size: 4, mimeType: 'application/pdf',
    };
    const content = new Uint8Array([1, 2, 3, 4]);
    const digest = createHash('sha256').update(content).digest('hex');
    function scanEvent(hash = digest) {
      return {
        actorType: 'candidate', fromStatus: 'APPLIED', toStatus: 'APPLIED',
        createdAt: new Date('2026-01-01T00:00:02Z'),
        metadata: { documentId: binding.id, documentType: binding.type, scanEvidence: {
          version: 1, verdict: 'clean', engine: 'clamd', sha256: hash,
          objectKeySha256: createHash('sha256').update(binding.storagePath, 'utf8').digest('hex'),
          checkedAt: '2026-01-01T00:00:01.000Z', size: binding.size, mimeType: binding.mimeType,
        } },
      };
    }
    function prepareRequired(provider: 'supabase' | 'authjs' = 'supabase') {
      vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'required');
      (validateAction as any).mockResolvedValue({ ...mockAuthResult, user: { ...mockAuthUser, provider } });
      (prisma.userProfile.findUnique as any).mockResolvedValue({
        onboardingComplete: false, interpreterId: 42, role: 'interpreter', bankName: 'Banco Popular', bankAccount: '1234567890',
        bankAccountType: 'Ahorro', bankCedula: '001-1234567-8',
      });
      (prisma.interpreter.findUnique as any).mockResolvedValue({
        documentosCompleto: false, banco: 'Banco Popular', cuentaPago: '1234567890',
        tipoCuenta: 'Ahorro', cedulaRnc: '001-1234567-8',
      });
      (prisma.recruitmentDocument.findFirst as any).mockResolvedValueOnce(binding).mockResolvedValueOnce(null).mockResolvedValueOnce(binding);
      (prisma.recruitmentEvent.findMany as any).mockResolvedValue([scanEvent()]);
      vi.mocked(readVerifiedDocumentBytes).mockResolvedValue(content.buffer);
    }

    it.each(['missing', 'ambiguous', 'altered', 'invalid-mode'])('does not activate when required identity security is %s', async scenario => {
      prepareRequired();
      if (scenario === 'missing') (prisma.recruitmentEvent.findMany as any).mockResolvedValue([]);
      if (scenario === 'ambiguous') (prisma.recruitmentEvent.findMany as any).mockResolvedValue([scanEvent(), scanEvent()]);
      if (scenario === 'altered') vi.mocked(readVerifiedDocumentBytes).mockResolvedValue(null);
      if (scenario === 'invalid-mode') {
        vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'typo');
        // The invalid-mode guard returns before reading the exact binding.
        (prisma.recruitmentDocument.findFirst as any).mockReset().mockResolvedValueOnce(binding).mockResolvedValueOnce(null);
      }
      expect(await completeOnboarding()).toMatchObject({ success: false });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(revalidateInterpreterProfileRecords).not.toHaveBeenCalled();
      if (scenario !== 'altered') expect(readVerifiedDocumentBytes).not.toHaveBeenCalled();
    });

    it.each(['supabase', 'authjs'] as const)('verifies bytes before transaction and activates with unchanged evidence for %s', async provider => {
      prepareRequired(provider);
      const profileUpdate = vi.fn().mockResolvedValue({ interpreterId: 42 });
      const interpreterUpdate = vi.fn().mockResolvedValue({ id: 42 });
      const txFind = vi.fn().mockResolvedValueOnce(binding).mockResolvedValueOnce(null).mockResolvedValueOnce(binding);
      const txEvents = vi.fn().mockResolvedValue([scanEvent()]);
      (prisma.$transaction as any).mockImplementationOnce(async (cb: any) => {
        expect(readVerifiedDocumentBytes).toHaveBeenCalledExactlyOnceWith(binding.storagePath, binding.size, digest);
        return cb({ recruitmentApplication: hiredLookup(), recruitmentDocument: { findFirst: txFind }, recruitmentEvent: { findMany: txEvents },
          userProfile: { update: profileUpdate, findUnique: vi.fn().mockResolvedValue(profileReady) }, interpreter: { update: interpreterUpdate, findUnique: vi.fn().mockResolvedValue(interpreterReady) } });
      });
      expect(await completeOnboarding()).toMatchObject({ success: true });
      expect(interpreterUpdate).toHaveBeenCalledOnce();
      expect(profileUpdate).toHaveBeenCalledTimes(provider === 'supabase' ? 1 : 0);
      expect(txEvents).toHaveBeenCalledWith(expect.objectContaining({ where: { applicationId: 'app-1', eventType: 'DOCUMENT_UPLOADED', metadata: { path: ['documentId'], equals: binding.id } }, take: 2 }));
      expect(readVerifiedDocumentBytes).toHaveBeenCalledTimes(1);
    });

    it('blocks activation if the evidence digest changes during finalization', async () => {
      prepareRequired();
      const update = vi.fn();
      (prisma.$transaction as any).mockImplementationOnce(async (cb: any) => cb({
        recruitmentApplication: hiredLookup(),
        recruitmentDocument: { findFirst: vi.fn().mockResolvedValueOnce(binding).mockResolvedValueOnce(null).mockResolvedValueOnce(binding) },
        recruitmentEvent: { findMany: vi.fn().mockResolvedValue([scanEvent('a'.repeat(64))]) },
        userProfile: { update }, interpreter: { update },
      }));
      expect(await completeOnboarding()).toMatchObject({ success: false, code: 'CONFLICT' });
      expect(update).not.toHaveBeenCalled();
    });

    it.each(['relinked', 'completed', 'bank-reset', 'hiring-link'])('blocks concurrent %s without updating either profile', async scenario => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue(profileReady);
      (prisma.recruitmentDocument.findFirst as any).mockResolvedValueOnce(binding).mockResolvedValueOnce(null);
      const update = vi.fn();
      const current = scenario === 'relinked' ? { ...profileReady, interpreterId: 99 }
        : scenario === 'completed' ? { ...profileReady, onboardingComplete: true }
        : scenario === 'bank-reset' ? { ...profileReady, bankAccount: null } : profileReady;
      (prisma.$transaction as any).mockImplementationOnce(async (cb: any) => cb({
        recruitmentApplication: scenario === 'hiring-link' ? { findFirst: vi.fn().mockResolvedValue(null) } : hiredLookup(),
        recruitmentDocument: { findFirst: vi.fn().mockResolvedValueOnce(binding).mockResolvedValueOnce(null) },
        userProfile: { update, findUnique: vi.fn().mockResolvedValue(current) }, interpreter: { update },
      }));
      expect(await completeOnboarding()).toMatchObject({ success: false, code: 'CONFLICT' });
      expect(update).not.toHaveBeenCalled();
    });

    it('completes onboarding for Supabase user in transaction', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.recruitmentDocument.findFirst as any).mockResolvedValueOnce({ id: 'document-1', status: 'APPROVED', createdAt: new Date('2026-01-01T00:00:00Z') }).mockResolvedValueOnce(null);
      (prisma.userProfile.findUnique as any).mockResolvedValue({
        onboardingComplete: false, interpreterId: 42, role: 'interpreter',
        termsAcceptedAt: new Date(),
        bankName: 'Banco Popular',
        bankAccount: '1234567890',
        bankAccountType: 'Ahorro',
        bankCedula: '001-1234567-8',
      });
      (prisma.$transaction as any).mockImplementation(async (cb: any) => {
        const tx = {
          recruitmentApplication: hiredLookup(),
          recruitmentDocument: { findFirst: vi.fn().mockResolvedValueOnce({ id: 'document-1', status: 'APPROVED', createdAt: new Date('2026-01-01T00:00:00Z') }).mockResolvedValueOnce(null) },
          userProfile: { update: vi.fn().mockResolvedValue({ interpreterId: 42 }), findUnique: vi.fn().mockResolvedValue(profileReady) },
          interpreter: { update: vi.fn().mockResolvedValue({ id: 42 }) },
        };
        return cb(tx);
      });

      const result = await completeOnboarding();

      expect(result.success).toBe(true);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
      expect(readVerifiedDocumentBytes).not.toHaveBeenCalled();
      expect(prisma.recruitmentEvent.findMany).not.toHaveBeenCalled();
    });
  });

  describe('getOnboardingStatus', () => {
    it('returns canonical state for Supabase user', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.recruitmentDocument.findFirst as any).mockResolvedValueOnce({ id: 'document-1', status: 'APPROVED', createdAt: new Date('2026-01-01T00:00:00Z') }).mockResolvedValueOnce(null);
      (prisma.userProfile.findUnique as any).mockResolvedValue({
        termsAcceptedAt: new Date(),
        bankName: 'Banco Popular',
        bankAccount: '1234567890',
        bankAccountType: 'Ahorro',
        bankCedula: '001-1234567-8',
        onboardingComplete: true,
      });

      const result = await getOnboardingStatus();

      expect(result.success).toBe(true);
      expect(result.data).toEqual({
        termsAccepted: true,
        bankingComplete: true,
        identityApproved: true,
        onboardingComplete: true,
      });
    });

    it('does not report banking complete when account type is missing', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.userProfile.findUnique as any).mockResolvedValue({
        termsAcceptedAt: new Date(),
        bankName: 'Banco Popular',
        bankAccount: '1234567890',
        bankAccountType: null,
        bankCedula: '001-1234567-8',
        onboardingComplete: false,
      });

      const result = await getOnboardingStatus();

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({
        termsAccepted: true,
        bankingComplete: false,
        onboardingComplete: false,
      });
    });

    it('returns incomplete for user without data', async () => {
      (validateAction as any).mockResolvedValue(mockAuthResult);
      (prisma.legalAgreementAcceptance.findFirst as any).mockResolvedValue(null);
      (prisma.userProfile.findUnique as any).mockResolvedValue({
        termsAcceptedAt: null,
        bankName: null,
        bankAccount: null,
        bankCedula: null,
        onboardingComplete: false,
      });

      const result = await getOnboardingStatus();

      expect(result.success).toBe(true);
      expect(result.data).toEqual({
        termsAccepted: false,
        bankingComplete: false,
        identityApproved: false,
        onboardingComplete: false,
      });
    });
  });
});