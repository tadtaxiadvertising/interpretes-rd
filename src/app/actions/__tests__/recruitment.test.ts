import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ApplicantData } from '@/lib/validators/recruitment';

const m = vi.hoisted(() => ({
  notifyRecruitmentAdmins: vi.fn(),
  notifyCandidateMilestone: vi.fn(),
  cookieGet: vi.fn(),
  cookieSet: vi.fn(),
  actor: null as any,
  candidateFindUnique: vi.fn(),
  applicationFindUnique: vi.fn(),
  sessionFindFirst: vi.fn(),
  inviteCandidateAuthUser: vi.fn(),
}));

vi.mock('@/lib/notifications/notify-candidate', () => ({ notifyCandidateMilestone: m.notifyCandidateMilestone }));
vi.mock('@/lib/notifications/notify-recruitment', () => ({ notifyRecruitmentAdmins: m.notifyRecruitmentAdmins }));

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: m.cookieGet, set: m.cookieSet }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth/actions', () => ({
  validateAction: vi.fn(async () =>
    m.actor
      ? { user: m.actor, profile: m.actor }
      : { error: 'Not authenticated', code: 'UNAUTHORIZED' as const }
  ),
}));

vi.mock('@/lib/supabase/auth-users', () => ({
  inviteCandidateAuthUser: (...args: any[]) => m.inviteCandidateAuthUser(...args),
}));

vi.mock('@/lib/prisma', () => ({
  default: {
    $transaction: vi.fn(),
    recruitmentCandidate: { findUnique: m.candidateFindUnique, update: vi.fn() },
    recruitmentApplication: { findUnique: m.applicationFindUnique },
    recruitmentDocument: { findFirst: vi.fn() },
    recruitmentEvent: { findMany: vi.fn() },
    roleplaySession: { findFirst: m.sessionFindFirst },
    userProfile: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
    },
    rbacUser: { findUnique: vi.fn(), findFirst: vi.fn() },
    interpreter: { findFirst: vi.fn() },
  },
}));

vi.mock('@/lib/recruitment/documents', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/recruitment/documents')>(),
  readVerifiedDocumentBytes: vi.fn(),
}));

import { readVerifiedDocumentBytes } from '@/lib/recruitment/documents';
import prisma from '@/lib/prisma';
import {
  submitApplicationAction,
  getMyApplicationAction,
  acknowledgeInductionAction,
  markApplicationReadyAction,
  hireCandidate,
  deleteCandidate,
  updateRecruitmentCandidateAction,
} from '@/app/actions/recruitment';
import { createApplicationRef, APPLICATION_REF_COOKIE } from '@/lib/recruitment/application-ref';

const mockPrisma = prisma as any;

const validApplicant: ApplicantData = {
  name: 'Ana Perez',
  email: 'ANA@Example.com ',
  phone: '+18095551234',
  country: 'Santiago',
  englishLevel: 'C1',
  speedtestMbps: 50,
  efsetLink: 'https://www.efset.org/cert/abc123',
};

function makeTx(overrides: Record<string, any> = {}) {
  return {
    recruitmentCandidate: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 1 }),
      update: vi.fn().mockResolvedValue({ id: 1 }),
    },
    recruitmentApplication: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'app-1', status: 'APPLIED' }),
      update: vi.fn().mockResolvedValue({ id: 'app-1' }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    recruitmentEvent: {
      create: vi.fn().mockResolvedValue({ id: 'evt-1' }),
    },
    roleplaySession: {
      findFirst: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    interpreter: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 99 }),
      update: vi.fn().mockResolvedValue({ id: 99 }),
    },
    userProfile: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'auth-user-1' }),
    },
    rbacUser: { findFirst: vi.fn().mockResolvedValue(null) },
    ...overrides,
  };
}

function existingCandidate(overrides: Record<string, any> = {}) {
  return {
    id: 7,
    name: 'Ana Perez',
    telefono: '+18095551234',
    pais: 'República Dominicana',
    englishLevel: 'C1',
    speedtestMbps: 50,
    notas: '{"efsetLink":"https://www.efset.org/cert/old"}',
    applications: [{ id: 'app-existing', status: 'APPLIED' }],
    ...overrides,
  };
}

describe('submitApplicationAction (create-or-resume with ownership)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks does not clear queued mockImplementationOnce callbacks.
    // A rejected provider identity may never reach the provisioning transaction.
    mockPrisma.$transaction.mockReset();
    m.actor = null;
    m.cookieGet.mockReturnValue(undefined);
    (mockPrisma.userProfile.findUnique as any).mockResolvedValue(null);
    mockPrisma.userProfile.findMany.mockResolvedValue([]);
    mockPrisma.rbacUser.findFirst.mockResolvedValue(null);
    mockPrisma.interpreter.findFirst.mockResolvedValue(null);
    (mockPrisma.userProfile.upsert as any).mockResolvedValue({ id: 'auth-user-1' });
    (mockPrisma.rbacUser.findUnique as any).mockResolvedValue(null);
    m.inviteCandidateAuthUser.mockResolvedValue({ user: { id: 'auth-user-1', email: 'ana@example.com' }, invited: true });
    process.env.AUTH_SECRET = 'test-secret-for-application-ref';
  });

  afterEach(() => {
    delete process.env.AUTH_SECRET;
  });

  it('creates candidate + application + event for a new applicant and issues the ownership cookie', async () => {
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await submitApplicationAction(validApplicant);

    expect(result.success).toBe(true);
    expect('candidateId' in result && result.candidateId).toBe(1);
    expect('applicationId' in result && result.applicationId).toBe('app-1');
    expect('alreadyApplied' in result && result.alreadyApplied).toBe(false);
    expect(m.notifyRecruitmentAdmins).toHaveBeenCalledExactlyOnceWith({ kind: 'application-created', applicationId: 'app-1' });
    expect(m.notifyCandidateMilestone).toHaveBeenCalledExactlyOnceWith({ applicationId: 'app-1', status: 'APPLIED', version: 0 });
    expect('funnelStep' in result && result.funnelStep).toBe(2);
    expect(m.inviteCandidateAuthUser).toHaveBeenCalledWith(expect.objectContaining({
      email: 'ana@example.com',
      displayName: 'Ana Perez',
      redirectTo: expect.stringContaining('/auth/callback?next=%2Fcandidate'),
    }));
    expect(tx.userProfile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ id: 'auth-user-1', email: 'ana@example.com', role: 'candidate', interpreterId: null }),
    }));
    expect(mockPrisma.userProfile.upsert).not.toHaveBeenCalled();
    expect('accountAccess' in result && result.accountAccess).toBe('invited');
    expect(tx.recruitmentCandidate.create).toHaveBeenCalledTimes(1);
    expect(tx.recruitmentCandidate.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'ana@example.com',
          pais: 'Santiago',
          fuente: 'Web Portal',
        }),
      })
    );
    expect(tx.recruitmentApplication.create).toHaveBeenCalledTimes(1);
    expect(tx.recruitmentEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.recruitmentCandidate.update).not.toHaveBeenCalled();
    expect(m.cookieSet).toHaveBeenCalledTimes(1);
    expect(m.cookieSet.mock.calls[0][0]).toBe(APPLICATION_REF_COOKIE);
    expect(m.cookieSet.mock.calls[0][1]).toContain('1.');
  });

  it('preserves a saved application and returns manual recovery when account provisioning fails', async () => {
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    m.inviteCandidateAuthUser.mockRejectedValueOnce(new Error('PRIVATE_INVITATION_PROVIDER_DETAIL'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await submitApplicationAction(validApplicant);
      expect(result).toMatchObject({ success: true, candidateId: 1, applicationId: 'app-1', accountAccess: 'manual' });
      expect(tx.recruitmentApplication.create).toHaveBeenCalledOnce();
      expect(m.cookieSet).toHaveBeenCalledOnce();
      expect(mockPrisma.userProfile.upsert).not.toHaveBeenCalled();
      expect(m.notifyCandidateMilestone).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith('[recruitment] Candidate account provisioning deferred:', 'Error');
      expect(JSON.stringify(warn.mock.calls)).not.toContain('PRIVATE_INVITATION_PROVIDER_DETAIL');
    } finally {
      warn.mockRestore();
    }
  });

  const safeProfile = { id: 'auth-user-1', email: 'ana@example.com', role: 'candidate', interpreterId: null, onboardingComplete: false };

  it.each([
    { role: 'admin' }, { role: 'interpreter' }, { role: null },
    { interpreterId: 99 }, { onboardingComplete: true }, { email: 'ANA@example.com' },
  ])('rejects incompatible existing account before creating an application (%j)', async change => {
    const tx = makeTx();
    tx.userProfile.findMany.mockResolvedValue([{ ...safeProfile, ...change }]);
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    expect(await submitApplicationAction(validApplicant)).toMatchObject({ success: false });
    expect(tx.recruitmentCandidate.create).not.toHaveBeenCalled();
    expect(tx.recruitmentApplication.create).not.toHaveBeenCalled();
    expect(m.inviteCandidateAuthUser).not.toHaveBeenCalled();
    expect(m.cookieSet).not.toHaveBeenCalled();
  });

  it.each(['rbac', 'interpreter', 'duplicate'])('rejects an existing %s collision before application mutation', async kind => {
    const tx = makeTx();
    if (kind === 'rbac') tx.rbacUser.findFirst.mockResolvedValue({ id: 'legacy' });
    if (kind === 'interpreter') tx.interpreter.findFirst.mockResolvedValue({ id: 99 });
    if (kind === 'duplicate') tx.userProfile.findMany.mockResolvedValue([safeProfile, { ...safeProfile, id: 'other' }]);
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    expect(await submitApplicationAction(validApplicant)).toMatchObject({ success: false });
    expect(tx.recruitmentCandidate.create).not.toHaveBeenCalled();
    expect(m.inviteCandidateAuthUser).not.toHaveBeenCalled();
  });

  it('preserves an existing compatible candidate without writing the profile', async () => {
    const tx = makeTx();
    tx.userProfile.findMany.mockResolvedValue([safeProfile]);
    mockPrisma.userProfile.findMany.mockResolvedValue([safeProfile]);
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    expect(await submitApplicationAction(validApplicant)).toMatchObject({ success: true, accountAccess: 'existing' });
    expect(tx.userProfile.create).not.toHaveBeenCalled();
    expect(mockPrisma.userProfile.update).not.toHaveBeenCalled();
    expect(mockPrisma.userProfile.upsert).not.toHaveBeenCalled();
    expect(m.inviteCandidateAuthUser).not.toHaveBeenCalled();
  });

  it.each(['existing-provider', 'changed-role', 'id-collision', 'wrong-email', 'create-conflict'])('preserves the application and defers account provisioning on %s', async scenario => {
    const tx = makeTx();
    const provision = makeTx();
    if (scenario === 'existing-provider') m.inviteCandidateAuthUser.mockResolvedValueOnce({ user: { id: 'auth-user-1', email: 'ana@example.com' }, invited: false });
    if (scenario === 'wrong-email') m.inviteCandidateAuthUser.mockResolvedValueOnce({ user: { id: 'auth-user-1', email: 'other@example.com' }, invited: true });
    if (scenario === 'changed-role') provision.userProfile.findMany.mockResolvedValue([{ ...safeProfile, role: 'interpreter' }]);
    if (scenario === 'id-collision') provision.userProfile.findUnique.mockResolvedValue({ ...safeProfile, email: 'other@example.com' });
    if (scenario === 'create-conflict') provision.userProfile.create.mockRejectedValueOnce({ code: 'P2002' });
    const expectedTransactions = scenario === 'wrong-email' ? 1 : 2;
    let transactionCount = 0;
    mockPrisma.$transaction.mockImplementation(async (cb: any) => {
      transactionCount++;
      if (transactionCount > expectedTransactions) throw new Error('Unexpected transaction in fixture');
      return cb(transactionCount === 1 ? tx : provision);
    });
    expect(await submitApplicationAction(validApplicant)).toMatchObject({ success: true, accountAccess: 'manual' });
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(expectedTransactions);
    expect(tx.recruitmentApplication.create).toHaveBeenCalledOnce();
    expect(mockPrisma.userProfile.update).not.toHaveBeenCalled();
    expect(mockPrisma.userProfile.upsert).not.toHaveBeenCalled();
    if (scenario === 'create-conflict') {
      expect(provision.userProfile.create).toHaveBeenCalledExactlyOnceWith({
        data: { id: 'auth-user-1', email: 'ana@example.com', displayName: 'Ana Perez', role: 'candidate', interpreterId: null },
      });
    } else {
      expect(provision.userProfile.create).not.toHaveBeenCalled();
    }
    expect(m.notifyCandidateMilestone).not.toHaveBeenCalled();
  });

  it('resumes an existing candidate with the ownership cookie: full update, ids returned, cookie re-issued', async () => {
    const tx = makeTx({
      recruitmentCandidate: {
        findUnique: vi.fn().mockResolvedValue(existingCandidate()),
        create: vi.fn(),
        update: vi.fn().mockResolvedValue({ id: 7 }),
      },
    });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    m.cookieGet.mockReturnValue({ value: createApplicationRef(7, 'app-existing') });

    const result = await submitApplicationAction(validApplicant);

    expect(result.success).toBe(true);
    expect('candidateId' in result && result.candidateId).toBe(7);
    expect('applicationId' in result && result.applicationId).toBe('app-existing');
    expect('alreadyApplied' in result && result.alreadyApplied).toBe(true);
    expect(m.notifyRecruitmentAdmins).not.toHaveBeenCalled();
    expect(tx.recruitmentCandidate.create).not.toHaveBeenCalled();
    expect(tx.recruitmentCandidate.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 7 },
        data: expect.objectContaining({ name: 'Ana Perez', telefono: '+18095551234' }),
      })
    );
    expect(m.cookieSet).toHaveBeenCalledTimes(1);
  });

  it('treats an authenticated account whose email matches as the owner', async () => {
    const tx = makeTx({
      recruitmentCandidate: {
        findUnique: vi.fn().mockResolvedValue(existingCandidate()),
        create: vi.fn(),
        update: vi.fn().mockResolvedValue({ id: 7 }),
      },
    });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    m.actor = {
      userId: 'u-1',
      email: 'ana@example.com',
      role: 'interpreter',
      interpreterId: null,
      profileId: 'p-1',
    };
    m.candidateFindUnique.mockResolvedValue({
      id: 7,
      applications: [{ id: 'app-existing' }],
    });

    const result = await submitApplicationAction(validApplicant);

    expect(result.success).toBe(true);
    expect('candidateId' in result && result.candidateId).toBe(7);
    expect(tx.recruitmentCandidate.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: 'Ana Perez' }),
      })
    );
    expect(m.cookieSet).toHaveBeenCalledTimes(1);
  });

  it('WITHOUT ownership never overwrites existing PII: only empty fields are filled', async () => {
    const tx = makeTx({
      recruitmentCandidate: {
        findUnique: vi.fn().mockResolvedValue(
          existingCandidate({
            name: 'Nombre Original',
            telefono: '+18095559999',
            pais: null,
            englishLevel: 'B1',
            speedtestMbps: null,
            notas: null,
          })
        ),
        create: vi.fn(),
        update: vi.fn().mockResolvedValue({ id: 7 }),
      },
    });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await submitApplicationAction(validApplicant);

    expect(result.success).toBe(true);
    // No ids are disclosed to an unauthenticated third party.
    expect('candidateId' in result).toBe(false);
    expect('applicationId' in result).toBe(false);
    expect('alreadyApplied' in result && result.alreadyApplied).toBe(true);
    expect(m.notifyRecruitmentAdmins).not.toHaveBeenCalled();
    expect(m.cookieSet).not.toHaveBeenCalled();
    // The unverified submission must not create or mutate the linked interpreter.
    expect(tx.interpreter.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { emailCorporativo: { equals: 'ana@example.com', mode: 'insensitive' } } }));
    expect(tx.interpreter.create).not.toHaveBeenCalled();
    expect(tx.interpreter.update).not.toHaveBeenCalled();

    const updateData = tx.recruitmentCandidate.update.mock.calls[0][0].data;
    expect(updateData.name).toBeUndefined();
    expect(updateData.telefono).toBeUndefined();
    expect(updateData.englishLevel).toBeUndefined();
    expect(updateData.pais).toBe('Santiago');
    expect(updateData.speedtestMbps).toBe(50);
    expect(updateData.notas).toContain('efsetLink');
    // No duplicate candidate/application is created.
    expect(tx.recruitmentCandidate.create).not.toHaveBeenCalled();
    expect(tx.recruitmentApplication.create).not.toHaveBeenCalled();
  });

  it('still resumes without a cookie when no existing fields are present (legacy records)', async () => {
    const tx = makeTx({
      recruitmentCandidate: {
        findUnique: vi.fn().mockResolvedValue({
          id: 9,
          name: null,
          telefono: null,
          pais: null,
          englishLevel: null,
          speedtestMbps: null,
          notas: null,
          applications: [{ id: 'app-race', status: 'APPLIED' }],
        }),
        create: vi.fn(),
        update: vi.fn().mockResolvedValue({ id: 9 }),
      },
    });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await submitApplicationAction(validApplicant);

    expect(result.success).toBe(true);
    expect('candidateId' in result).toBe(false);
    expect(tx.recruitmentCandidate.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 9 },
        data: expect.objectContaining({ name: 'Ana Perez' }),
      })
    );
    expect(tx.recruitmentApplication.create).not.toHaveBeenCalled();
    expect(tx.recruitmentApplication.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'app-race' } })
    );
  });

  it.each(['P2002', 'P2034'])('recovers from a concurrent %s race by resuming', async code => {
    const tx = makeTx({
      recruitmentCandidate: {
        findUnique: vi.fn().mockResolvedValue(existingCandidate()),
        update: vi.fn().mockResolvedValue({ id: 7 }),
        create: vi.fn(),
      },
    });

    const conflict = Object.assign(new Error('Concurrent write conflict'), { code });
    let call = 0;
    mockPrisma.$transaction.mockImplementation(async (cb: any) => {
      call += 1;
      if (call === 1) throw conflict;
      return cb(tx);
    });

    const result = await submitApplicationAction(validApplicant);

    expect(result.success).toBe(true);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ alreadyApplied: true });
    expect(result).not.toHaveProperty('candidateId');
    expect(m.cookieSet).not.toHaveBeenCalled();
    expect(m.inviteCandidateAuthUser).not.toHaveBeenCalled();
  });

  it('recovers after three consecutive serialization conflicts without granting ownership', async () => {
    const tx = makeTx({
      recruitmentCandidate: {
        findUnique: vi.fn().mockResolvedValue(existingCandidate()),
        update: vi.fn().mockResolvedValue({ id: 7 }),
        create: vi.fn(),
      },
    });
    mockPrisma.$transaction
      .mockRejectedValueOnce({ code: 'P2034' })
      .mockRejectedValueOnce({ code: 'P2034' })
      .mockRejectedValueOnce({ code: 'P2034' })
      .mockImplementation(async (cb: any) => cb(tx));

    const result = await submitApplicationAction(validApplicant);
    expect(result).toMatchObject({ success: true, alreadyApplied: true });
    expect(result).not.toHaveProperty('candidateId');
    expect(result).not.toHaveProperty('applicationId');
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(4);
    expect(tx.recruitmentCandidate.create).not.toHaveBeenCalled();
    expect(m.cookieSet).not.toHaveBeenCalled();
    expect(m.inviteCandidateAuthUser).not.toHaveBeenCalled();
    expect(m.notifyRecruitmentAdmins).not.toHaveBeenCalled();
    expect(m.notifyCandidateMilestone).not.toHaveBeenCalled();
  });

  it('rechecks protected accounts after a serialization conflict', async () => {
    const tx = makeTx();
    tx.userProfile.findMany.mockResolvedValue([{ ...safeProfile, role: 'interpreter', interpreterId: 42 }]);
    mockPrisma.$transaction
      .mockRejectedValueOnce({ code: 'P2034' })
      .mockImplementation(async (cb: any) => cb(tx));
    expect(await submitApplicationAction(validApplicant)).toMatchObject({ success: false });
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
    expect(tx.recruitmentCandidate.create).not.toHaveBeenCalled();
    expect(tx.recruitmentApplication.create).not.toHaveBeenCalled();
    expect(m.cookieSet).not.toHaveBeenCalled();
    expect(m.inviteCandidateAuthUser).not.toHaveBeenCalled();
  });

  it.each([{ code: 'P2034', attempts: 5 }, { code: 'P2002', attempts: 5 }, { code: 'P2028', attempts: 1 }])(
    'bounds retries for $code and never repeats external side effects', async ({ code, attempts }) => {
      mockPrisma.$transaction.mockRejectedValue({ code });
      expect(await submitApplicationAction(validApplicant)).toMatchObject({ success: false });
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(attempts);
      expect(m.notifyRecruitmentAdmins).not.toHaveBeenCalled();
      expect(m.notifyCandidateMilestone).not.toHaveBeenCalled();
      expect(m.cookieSet).not.toHaveBeenCalled();
      expect(m.inviteCandidateAuthUser).not.toHaveBeenCalled();
    },
  );

  it('derives funnel step 4 when the candidate already submitted the roleplay', async () => {
    const tx = makeTx({
      recruitmentCandidate: {
        findUnique: vi.fn().mockResolvedValue(existingCandidate()),
        create: vi.fn(),
        update: vi.fn().mockResolvedValue({ id: 7 }),
      },
      roleplaySession: {
        findFirst: vi.fn().mockResolvedValue({ status: 'SUBMITTED' }),
        updateMany: vi.fn(),
      },
    });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await submitApplicationAction(validApplicant);

    expect(result.success).toBe(true);
    expect('funnelStep' in result && result.funnelStep).toBe(4);
  });

  it('rejects malformed input without touching the database', async () => {
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(makeTx()));

    const result = await submitApplicationAction({
      ...validApplicant,
      email: 'not-an-email',
    });

    expect(result.success).toBe(false);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('getMyApplicationAction (recovery)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.actor = null;
    m.cookieGet.mockReturnValue(undefined);
    process.env.AUTH_SECRET = 'test-secret-for-application-ref';
  });

  afterEach(() => {
    delete process.env.AUTH_SECRET;
  });

  it('returns found=false without any ownership proof', async () => {
    const result = await getMyApplicationAction();

    expect(result.success).toBe(true);
    expect(result.data.found).toBe(false);
    expect(m.candidateFindUnique).not.toHaveBeenCalled();
  });

  it('returns found=false for a tampered cookie', async () => {
    m.cookieGet.mockReturnValue({ value: '1.eyJjIjo3fQ.forgedsignature' });

    const result = await getMyApplicationAction();

    expect(result.success).toBe(true);
    expect(result.data.found).toBe(false);
  });

  it('restores name, status and the server-derived step for the owner', async () => {
    m.cookieGet.mockReturnValue({ value: createApplicationRef(7, 'app-existing') });
    m.candidateFindUnique.mockResolvedValue({
      id: 7,
      name: 'Ana Perez',
      email: 'ana@example.com',
      applications: [{ id: 'app-existing', status: 'APPLIED', currentStep: 'APPLICATION' }],
    });
    m.sessionFindFirst.mockResolvedValue(null);

    const result = await getMyApplicationAction();

    expect(result.success).toBe(true);
    expect(result.data.found).toBe(true);
    expect((result.data as any).name).toBe('Ana Perez');
    expect(result.data.funnelStep).toBe(2);
  });

  it.each([
    { actor: null, allowed: false },
    { actor: { role: 'candidate', candidateId: 7 }, allowed: true },
    { actor: { role: 'candidate', candidateId: 99 }, allowed: false },
    { actor: { role: 'admin', candidateId: 7 }, allowed: false },
  ])('does not treat the public application cookie as document authorization: %j', async ({ actor, allowed }) => {
    m.actor = actor;
    m.cookieGet.mockReturnValue({ value: createApplicationRef(7, 'app-existing') });
    m.candidateFindUnique.mockResolvedValue({
      id: 7, name: 'Synthetic candidate', email: 'candidate@example.test',
      applications: [{ id: 'app-existing', status: 'APPLIED', currentStep: 'APPLICATION' }],
    });
    m.sessionFindFirst.mockResolvedValue(null);
    const result = await getMyApplicationAction();
    expect(result).toMatchObject({ success: true, data: { found: true, canUploadCv: allowed, funnelStep: 2 } });
  });

  it('derives step 4 from a submitted roleplay session (client cannot fake progress)', async () => {
    m.cookieGet.mockReturnValue({ value: createApplicationRef(7, 'app-existing') });
    m.candidateFindUnique.mockResolvedValue({
      id: 7,
      name: 'Ana Perez',
      email: 'ana@example.com',
      applications: [{ id: 'app-existing', status: 'ROLEPLAY_REVIEW', currentStep: 'ROLEPLAY' }],
    });
    m.sessionFindFirst.mockResolvedValue({ status: 'UNDER_REVIEW' });

    const result = await getMyApplicationAction();

    expect(result.success).toBe(true);
    expect(result.data.funnelStep).toBe(4);
  });
});

describe('acknowledgeInductionAction (step 2 -> 3, server-validated)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.actor = null;
    m.cookieGet.mockReturnValue(undefined);
    process.env.AUTH_SECRET = 'test-secret-for-application-ref';
  });

  afterEach(() => {
    delete process.env.AUTH_SECRET;
  });

  it('rejects anonymous requests without ownership proof', async () => {
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await acknowledgeInductionAction();

    expect(result.success).toBe(false);
    expect(result.code).toBe('UNAUTHORIZED');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('advances APPLIED -> ROLEPLAY_PENDING and records the induction event for the owner', async () => {
    const tx = makeTx({
      recruitmentApplication: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'app-existing',
          candidateId: 7,
          status: 'APPLIED',
          currentStep: 'APPLICATION',
          version: 2,
        }),
        create: vi.fn(),
        update: vi.fn().mockResolvedValue({ id: 'app-existing' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    m.cookieGet.mockReturnValue({ value: createApplicationRef(7, 'app-existing') });

    const result = await acknowledgeInductionAction();

    expect(result.success).toBe(true);
    expect(tx.recruitmentApplication.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'app-existing', status: 'APPLIED', version: 2 },
        data: expect.objectContaining({ status: 'ROLEPLAY_PENDING', currentStep: 'ROLEPLAY' }),
      })
    );
    expect(tx.recruitmentEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.recruitmentEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ eventType: 'INDUCTION_COMPLETED', toStatus: 'ROLEPLAY_PENDING' }),
      })
    );
  });

  it('is idempotent when the application already advanced past APPLICATION', async () => {
    const tx = makeTx({
      recruitmentApplication: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'app-existing',
          candidateId: 7,
          status: 'ROLEPLAY_PENDING',
          currentStep: 'ROLEPLAY',
        }),
        create: vi.fn(),
        update: vi.fn(),
      },
    });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    m.cookieGet.mockReturnValue({ value: createApplicationRef(7, 'app-existing') });

    const result = await acknowledgeInductionAction();

    expect(result.success).toBe(true);
    expect(tx.recruitmentApplication.update).not.toHaveBeenCalled();
    expect(tx.recruitmentEvent.create).not.toHaveBeenCalled();
  });

  it('rejects when the cookie points at an application of a different candidate', async () => {
    const tx = makeTx({
      recruitmentApplication: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'app-existing',
          candidateId: 999,
          status: 'APPLIED',
          currentStep: 'APPLICATION',
        }),
        create: vi.fn(),
        update: vi.fn(),
      },
    });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    m.cookieGet.mockReturnValue({ value: createApplicationRef(7, 'app-existing') });

    const result = await acknowledgeInductionAction();

    expect(result.success).toBe(false);
    expect(result.code).toBe('NOT_FOUND');
    expect(tx.recruitmentApplication.update).not.toHaveBeenCalled();
  });
});

describe('admin activation actions (transactional state machine)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'disabled');
    vi.mocked(readVerifiedDocumentBytes).mockReset();
    mockPrisma.recruitmentDocument.findFirst.mockReset().mockResolvedValue(null);
    mockPrisma.recruitmentEvent.findMany.mockReset().mockResolvedValue([]);
    m.actor = {
      userId: 'admin-1',
      email: 'admin@example.com',
      role: 'admin',
      interpreterId: null,
      profileId: 'p-admin',
    };
  });

  afterEach(() => vi.unstubAllEnvs());

  const identity = { id: 'doc-1', type: 'IDENTITY', status: 'APPROVED', createdAt: new Date('2026-01-01T00:00:02Z'), storagePath: 'app-1/identity/synthetic.pdf', size: 4, mimeType: 'application/pdf' };
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const evidenceEvent = (sha256 = digest) => ({ actorType: 'candidate', fromStatus: 'APPLIED', toStatus: 'APPLIED', createdAt: new Date('2026-01-01T00:00:02Z'), metadata: { documentId: identity.id, documentType: identity.type, scanEvidence: { version: 1, verdict: 'clean', engine: 'clamd', sha256, objectKeySha256: createHash('sha256').update(identity.storagePath, 'utf8').digest('hex'), checkedAt: '2026-01-01T00:00:01.000Z', size: identity.size, mimeType: identity.mimeType } } });
  const readyApplication = { id: 'app-1', status: 'READY_FOR_ACTIVATION', version: 5, hiredInterpreterId: null };

  function activationTx(application: Record<string, any>, overrides: Record<string, any> = {}) {
    return {
      recruitmentCandidate: {
        findUnique: vi.fn().mockResolvedValue({
          id: 7,
          email: 'ana@example.com',
          name: 'Ana Perez',
          telefono: '+18095551234',
          pais: 'República Dominicana',
          englishLevel: 'C1',
          speedtestMbps: 50,
          applications: [application],
        }),
        update: vi.fn().mockResolvedValue({ id: 7 }),
      },
      recruitmentApplication: {
        findUnique: vi.fn().mockResolvedValue({
          id: application.id,
          status: application.status,
          version: application.version,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({ id: application.id }),
      },
      recruitmentDocument: { findFirst: vi.fn().mockResolvedValueOnce(identity).mockResolvedValueOnce(null).mockResolvedValue(identity) },
      recruitmentEvent: { create: vi.fn().mockResolvedValue({ id: 'evt-1' }), findMany: vi.fn().mockResolvedValue([evidenceEvent()]) },
      systemConfig: { findUnique: vi.fn().mockResolvedValue({ value: '0.5' }) },
      interpreter: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 42 }),
        update: vi.fn().mockResolvedValue({ id: 42 }),
      },
      userProfile: {
        findMany: vi.fn().mockResolvedValue([{ id: 'profile-7', email: 'ana@example.com', role: 'candidate', interpreterId: null, onboardingComplete: false }]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      rbacUser: { findFirst: vi.fn().mockResolvedValue(null) },
      ...overrides,
    };
  }

  it('markApplicationReadyAction advances an open application through the state machine', async () => {
    const tx = activationTx({ id: 'app-1', status: 'INTERVIEW_REVIEW', version: 4 });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await markApplicationReadyAction(7);

    expect(result).toEqual({ success: true });
    expect(tx.recruitmentApplication.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'app-1', status: 'INTERVIEW_REVIEW', version: 4 },
        data: expect.objectContaining({ status: 'READY_FOR_ACTIVATION', currentStep: 'READY_FOR_ACTIVATION' }),
      })
    );
    expect(tx.recruitmentEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.recruitmentEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'READY_FOR_ACTIVATION',
      fromStatus: 'INTERVIEW_REVIEW',
      toStatus: 'READY_FOR_ACTIVATION',
      metadata: { candidateId: 7 },
    });
  });

  it('markApplicationReadyAction is idempotent once already ready', async () => {
    const tx = activationTx({ id: 'app-1', status: 'READY_FOR_ACTIVATION', version: 5 });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await markApplicationReadyAction(7);

    expect(result).toEqual({ success: true });
    expect(tx.recruitmentApplication.updateMany).not.toHaveBeenCalled();
    expect(tx.recruitmentEvent.create).not.toHaveBeenCalled();
  });

  it('markApplicationReadyAction rejects a closed application', async () => {
    const tx = activationTx({ id: 'app-1', status: 'REJECTED', version: 5 });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await markApplicationReadyAction(7);

    expect(result.success).toBe(false);
    expect(result.code).toBe('CONFLICT');
    expect(tx.recruitmentApplication.updateMany).not.toHaveBeenCalled();
  });

  it('markApplicationReadyAction requires an admin actor', async () => {
    m.actor = null;

    const result = await markApplicationReadyAction(7);

    expect(result.success).toBe(false);
    expect(result.code).toBe('UNAUTHORIZED');
  });

  it('denies a non-admin actor even when authorization adapter returns an actor', async () => {
    m.actor = { ...m.actor, role: 'candidate' };
    expect(await hireCandidate(7)).toMatchObject({ success: false, code: 'UNAUTHORIZED' });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['missing', 'pending', 'rejected', 'ambiguous'])('blocks hiring with %s identity in compatibility mode', async scenario => {
    const tx = activationTx(readyApplication);
    tx.recruitmentDocument.findFirst.mockReset()
      .mockResolvedValueOnce(scenario === 'missing' ? null : { ...identity, status: scenario === 'pending' ? 'UPLOADED' : scenario === 'rejected' ? 'REJECTED' : 'APPROVED' })
      .mockResolvedValueOnce(scenario === 'ambiguous' ? { id: 'other' } : null);
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    expect(await hireCandidate(7)).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    expect(tx.interpreter.create).not.toHaveBeenCalled();
    expect(tx.userProfile.updateMany).not.toHaveBeenCalled();
    expect(tx.recruitmentApplication.updateMany).not.toHaveBeenCalled();
    expect(readVerifiedDocumentBytes).not.toHaveBeenCalled();
  });

  function prepareRequired() {
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'required');
    mockPrisma.recruitmentApplication.findUnique.mockResolvedValue(readyApplication);
    mockPrisma.recruitmentDocument.findFirst.mockResolvedValueOnce(identity).mockResolvedValueOnce(null).mockResolvedValueOnce(identity);
    mockPrisma.recruitmentEvent.findMany.mockResolvedValue([evidenceEvent()]);
    vi.mocked(readVerifiedDocumentBytes).mockResolvedValue(bytes.buffer);
  }

  it.each(['missing-evidence', 'altered-bytes'])('blocks hiring before the transaction on %s', async scenario => {
    prepareRequired();
    if (scenario === 'missing-evidence') mockPrisma.recruitmentEvent.findMany.mockResolvedValue([]);
    else vi.mocked(readVerifiedDocumentBytes).mockResolvedValue(null);
    expect(await hireCandidate(7)).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('revalidates evidence inside the transaction after checking bytes', async () => {
    prepareRequired();
    const tx = activationTx(readyApplication);
    mockPrisma.$transaction.mockImplementation(async (cb: any) => {
      expect(readVerifiedDocumentBytes).toHaveBeenCalledExactlyOnceWith(identity.storagePath, identity.size, digest);
      return cb(tx);
    });
    expect(await hireCandidate(7)).toEqual({ success: true });
    expect(mockPrisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
    expect(tx.recruitmentEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { applicationId: 'app-1', eventType: 'DOCUMENT_UPLOADED', metadata: { path: ['documentId'], equals: identity.id } }, take: 2 }));
    expect(tx.interpreter.create).toHaveBeenCalledOnce();
  });

  it('blocks hiring if the evidence changes before the write', async () => {
    prepareRequired();
    const tx = activationTx(readyApplication);
    tx.recruitmentEvent.findMany.mockResolvedValue([evidenceEvent('a'.repeat(64))]);
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    expect(await hireCandidate(7)).toMatchObject({ success: false, code: 'CONFLICT' });
    expect(tx.interpreter.create).not.toHaveBeenCalled();
    expect(tx.userProfile.updateMany).not.toHaveBeenCalled();
  });

  it('blocks invalid security configuration but preserves already-hired retries without writes', async () => {
    vi.stubEnv('RECRUITMENT_DOCUMENT_SCAN_MODE', 'typo');
    const pending = activationTx(readyApplication);
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(pending));
    expect(await hireCandidate(7)).toMatchObject({ success: false, code: 'SERVICE_UNAVAILABLE' });
    expect(pending.interpreter.create).not.toHaveBeenCalled();
    const hired = activationTx({ ...readyApplication, status: 'HIRED', hiredInterpreterId: 42 });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(hired));
    expect(await hireCandidate(7)).toEqual({ success: true });
    expect(hired.recruitmentDocument.findFirst).not.toHaveBeenCalled();
    expect(hired.interpreter.create).not.toHaveBeenCalled();
    expect(hired.userProfile.updateMany).not.toHaveBeenCalled();
  });

  it('hireCandidate creates the interpreter, then advances READY_FOR_ACTIVATION -> HIRED with audit metadata', async () => {
    const tx = activationTx({ id: 'app-1', status: 'READY_FOR_ACTIVATION', version: 5, hiredInterpreterId: null });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await hireCandidate(7);

    expect(result).toEqual({ success: true });
    expect(tx.interpreter.create).toHaveBeenCalledTimes(1);
    const createOrder = tx.interpreter.create.mock.invocationCallOrder[0];
    const advanceOrder = tx.recruitmentApplication.updateMany.mock.invocationCallOrder[0];
    expect(advanceOrder).toBeGreaterThan(createOrder);
    expect(tx.recruitmentApplication.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'app-1', status: 'READY_FOR_ACTIVATION', version: 5 },
        data: expect.objectContaining({ status: 'HIRED', currentStep: 'HIRING' }),
      })
    );
    expect(tx.recruitmentApplication.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ hiredInterpreterId: 42 }) })
    );
    expect(tx.recruitmentEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.recruitmentEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'HIRED',
      toStatus: 'HIRED',
      metadata: { interpreterId: 42, candidateId: 7 },
    });
    expect(tx.recruitmentCandidate.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ fechaInicio: expect.any(Date) }) })
    );
  });

  it.each(['Santiago', 'Distrito Nacional', 'República Dominicana', 'Haití', null])('maps the candidate location %s without corrupting the interpreter country', async (location) => {
    const tx = activationTx({ id: 'app-1', status: 'READY_FOR_ACTIVATION', version: 5, hiredInterpreterId: null });
    const candidate = await tx.recruitmentCandidate.findUnique();
    tx.recruitmentCandidate.findUnique.mockResolvedValue({ ...candidate, pais: location });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    expect(await hireCandidate(7)).toEqual({ success: true });
    const profile = tx.interpreter.create.mock.calls[0][0].data;
    const isProvince = location === 'Santiago' || location === 'Distrito Nacional';
    expect(profile.pais).toBe(isProvince ? 'República Dominicana' : location);
    const metadata = JSON.parse(profile.notas);
    expect(metadata.province).toBe(isProvince ? location : undefined);
    expect(metadata.recruitmentCandidateId).toBe(7);
  });

  it('preserves the province when reusing an existing interpreter', async () => {
    const tx = activationTx(
      { id: 'app-1', status: 'READY_FOR_ACTIVATION', version: 5, hiredInterpreterId: null },
      { interpreter: { findMany: vi.fn().mockResolvedValue([{ id: 42, status: 'Inactivo', externalId: 'recruitment-candidate-7', emailCorporativo: 'ana@example.com', documentosCompleto: false, userProfile: null, hiredRecruitmentApplication: null }]), create: vi.fn(), update: vi.fn().mockResolvedValue({ id: 42 }) } }
    );
    const candidate = await tx.recruitmentCandidate.findUnique();
    tx.recruitmentCandidate.findUnique.mockResolvedValue({ ...candidate, pais: 'La Vega' });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    expect(await hireCandidate(7)).toEqual({ success: true });
    expect(tx.interpreter.create).not.toHaveBeenCalled();
    expect(tx.interpreter.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 42 },
      data: expect.objectContaining({ pais: 'República Dominicana' }),
    }));
    expect(JSON.parse(tx.interpreter.update.mock.calls[0][0].data.notas).province).toBe('La Vega');
  });

  const candidateProfile = { id: 'profile-7', email: 'ana@example.com', role: 'candidate', interpreterId: null, onboardingComplete: false };
  const reservedInterpreter = { id: 42, status: 'Inactivo', externalId: 'recruitment-candidate-7', emailCorporativo: 'ana@example.com', documentosCompleto: false, userProfile: null, hiredRecruitmentApplication: null };

  it.each([
    { profiles: [] },
    { profiles: [{ ...candidateProfile, role: 'admin' }] },
    { profiles: [{ ...candidateProfile, role: 'interpreter' }] },
    { profiles: [{ ...candidateProfile, onboardingComplete: true }] },
    { profiles: [{ ...candidateProfile, interpreterId: 99 }] },
    { profiles: [candidateProfile, { ...candidateProfile, id: 'another' }] },
  ])('blocks incompatible candidate profiles before operational writes (%j)', async ({ profiles }) => {
    const tx = activationTx(readyApplication);
    tx.userProfile.findMany.mockResolvedValue(profiles);
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    expect(await hireCandidate(7)).toMatchObject({ success: false, code: 'CONFLICT' });
    expect(tx.interpreter.create).not.toHaveBeenCalled();
    expect(tx.interpreter.update).not.toHaveBeenCalled();
    expect(tx.userProfile.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'Suspendido' },
    { status: 'Activo' },
    { status: null },
    { externalId: 'unrelated-identity' },
    { documentosCompleto: true },
    { userProfile: { id: 'other-profile' } },
    { hiredRecruitmentApplication: { id: 'other-application' } },
  ])('blocks unsafe reuse of an existing interpreter (%j)', async change => {
    const tx = activationTx(readyApplication);
    tx.interpreter.findMany.mockResolvedValue([{ ...reservedInterpreter, ...change }]);
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    expect(await hireCandidate(7)).toMatchObject({ success: false, code: 'CONFLICT' });
    expect(tx.interpreter.update).not.toHaveBeenCalled();
    expect(tx.interpreter.create).not.toHaveBeenCalled();
    expect(tx.userProfile.updateMany).not.toHaveBeenCalled();
  });

  it('blocks privileged RBAC collisions before changing the interpreter', async () => {
    const tx = activationTx(readyApplication);
    tx.rbacUser.findFirst.mockResolvedValue({ id: 'privileged' });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    expect(await hireCandidate(7)).toMatchObject({ success: false, code: 'CONFLICT' });
    expect(tx.interpreter.findMany).not.toHaveBeenCalled();
  });

  it('promotes only the selected candidate profile and aborts on a failed compare-and-set', async () => {
    const tx = activationTx(readyApplication);
    tx.userProfile.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    expect(await hireCandidate(7)).toMatchObject({ success: false, code: 'CONFLICT' });
    expect(tx.userProfile.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'profile-7', email: 'ana@example.com', role: 'candidate', interpreterId: null, onboardingComplete: false },
      data: { role: 'interpreter', interpreterId: 42 },
    });
    expect(tx.recruitmentApplication.updateMany).not.toHaveBeenCalled();
    expect(tx.recruitmentCandidate.update).not.toHaveBeenCalled();
  });

  it('hireCandidate refuses an application that is not ready for activation', async () => {
    const tx = activationTx({ id: 'app-1', status: 'INTERVIEW_REVIEW', version: 3, hiredInterpreterId: null });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await hireCandidate(7);

    expect(result.success).toBe(false);
    expect(result.code).toBe('CONFLICT');
    expect(tx.interpreter.create).not.toHaveBeenCalled();
    expect(tx.recruitmentApplication.updateMany).not.toHaveBeenCalled();
  });

  it('hireCandidate aborts the transaction when the HIRED transition loses a race', async () => {
    const tx = activationTx({ id: 'app-1', status: 'READY_FOR_ACTIVATION', version: 5, hiredInterpreterId: null });
    tx.recruitmentApplication.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await hireCandidate(7);

    expect(result.success).toBe(false);
    expect(result.code).toBe('CONFLICT');
    expect(tx.recruitmentApplication.update).not.toHaveBeenCalled();
    expect(tx.recruitmentCandidate.update).not.toHaveBeenCalled();
  });

  it('hireCandidate refuses before writing when the tariff is not configured', async () => {
    const tx = activationTx(
      { id: 'app-1', status: 'READY_FOR_ACTIVATION', version: 5, hiredInterpreterId: null },
      { systemConfig: { findUnique: vi.fn().mockResolvedValue(null) } }
    );
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await hireCandidate(7);

    expect(result.success).toBe(false);
    expect(result.code).toBe('SERVICE_UNAVAILABLE');
    expect(tx.interpreter.create).not.toHaveBeenCalled();
    expect(tx.recruitmentApplication.updateMany).not.toHaveBeenCalled();
  });
});


describe('deleteCandidate shared history guard',()=>{
  function fixture(){
    const query=vi.fn().mockResolvedValueOnce([{locked:1}]).mockResolvedValueOnce([{id:7,legacyScore:null,visible:true}]).mockResolvedValueOnce([{linked:false}]);
    const remove=vi.fn().mockResolvedValue({id:7});
    const cancel=vi.fn();
    mockPrisma.$transaction.mockReset().mockImplementation(async(cb:any)=>cb({
      $queryRaw:query,recruitmentCandidate:{delete:remove},roleplaySession:{updateMany:cancel},
    }));
    return {query,remove,cancel};
  }
  beforeEach(()=>{
    vi.clearAllMocks();
    m.actor={userId:'admin-1',role:'admin'};
  });
  it('does not cancel or detach historical sessions',async()=>{
    const f=fixture();
    f.query.mockReset().mockResolvedValueOnce([{locked:1}]).mockResolvedValueOnce([{id:7,legacyScore:null,visible:true}]).mockResolvedValueOnce([{linked:true}]);
    expect(await deleteCandidate(7)).toMatchObject({success:false,code:'CONFLICT'});
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.cancel).not.toHaveBeenCalled();
  });
  it('preserves deletion of an eligible candidate without a roleplay history',async()=>{
    const f=fixture();
    expect(await deleteCandidate(7)).toEqual({success:true});
    expect(f.query.mock.calls[0][1]).toBe('roleplay:candidate:7');
    expect(f.remove).toHaveBeenCalledExactlyOnceWith({where:{id:7},select:{id:true}});
    expect(f.cancel).not.toHaveBeenCalled();
  });
  it('fails closed on incomplete visibility or missing recipient',async()=>{
    for(const rows of [[],[{id:7,legacyScore:null,visible:false}]]){
      const f=fixture();
      f.query.mockReset().mockResolvedValueOnce([{locked:1}]).mockResolvedValueOnce(rows);
      expect(await deleteCandidate(7)).toMatchObject({success:false});
      expect(f.remove).not.toHaveBeenCalled();
      expect(f.cancel).not.toHaveBeenCalled();
    }
  });
  it('does not touch the database if unauthorized or invalid',async()=>{
    const f=fixture();
    expect(await deleteCandidate(0)).toMatchObject({success:false,code:'BAD_REQUEST'});
    m.actor=null;
    expect(await deleteCandidate(7)).toMatchObject({success:false,code:'UNAUTHORIZED'});
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
  });
});


describe('administrative candidate editing preserves identity', () => {
  const input = {
    id: 7, name: 'Ana Perez', email: 'ana@example.com', telefono: '+18095551234',
    pais: 'Santiago', englishLevel: 'C1', speedtestMbps: 50,
  };
  beforeEach(() => {
    vi.clearAllMocks();
    m.actor = { role: 'admin', userId: 'admin-1' };
    m.candidateFindUnique.mockReset().mockResolvedValue({ id: 7, email: 'ana@example.com', notas: '{"legacy":"keep"}' });
    mockPrisma.recruitmentCandidate.update.mockReset().mockResolvedValue({ id: 7 });
  });

  it('rejects a different email before writing any candidate fields', async () => {
    expect(await updateRecruitmentCandidateAction({ ...input, email: 'other@example.com' })).toMatchObject({ success: false, code: 'CONFLICT' });
    expect(mockPrisma.recruitmentCandidate.update).not.toHaveBeenCalled();
  });

  it('accepts unchanged email without writing it, preserves legacy notes and checks the original row', async () => {
    m.candidateFindUnique.mockResolvedValue({ id: 7, email: 'Ana@Example.com', notas: '{"legacy":"keep"}' });
    expect(await updateRecruitmentCandidateAction({ ...input, efsetLink: 'https://www.efset.org/cert/abc' })).toEqual({ success: true });
    expect(mockPrisma.recruitmentCandidate.update).toHaveBeenCalledWith({
      where: { id: 7, email: 'Ana@Example.com', notas: '{"legacy":"keep"}' },
      data: { name: input.name, telefono: input.telefono, pais: input.pais, englishLevel: input.englishLevel,
        speedtestMbps: input.speedtestMbps, notas: '{"legacy":"keep","efsetLink":"https://www.efset.org/cert/abc"}' },
      select: { id: true },
    });
  });

  it('returns conflict on concurrent identity or notes changes', async () => {
    mockPrisma.recruitmentCandidate.update.mockRejectedValueOnce({ code: 'P2025' });
    expect(await updateRecruitmentCandidateAction(input)).toMatchObject({ success: false, code: 'CONFLICT' });
  });

  it('denies a non-admin before reading the candidate', async () => {
    m.actor = { role: 'candidate', userId: 'candidate-1' };
    expect(await updateRecruitmentCandidateAction(input)).toMatchObject({ success: false, code: 'UNAUTHORIZED' });
    expect(m.candidateFindUnique).not.toHaveBeenCalled();
    expect(mockPrisma.recruitmentCandidate.update).not.toHaveBeenCalled();
  });
});
