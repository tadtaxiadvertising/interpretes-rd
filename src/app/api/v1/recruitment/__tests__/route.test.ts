// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  default: {
    $transaction: vi.fn(),
    recruitmentCandidate: { findMany: vi.fn() },
  },
}));

vi.mock('@/lib/api-auth', () => ({
  guardApiAuth: vi.fn(),
  resolveApiActor: vi.fn(),
}));

import { POST, GET } from '../route';
import prisma from '@/lib/prisma';
import { guardApiAuth, resolveApiActor } from '@/lib/api-auth';

const adminActor = {
  userId: 'a1',
  email: 'admin@x.com',
  role: 'admin',
  interpreterId: null,
  profileId: 'a1',
};

const validBody = {
  name: 'Jane Doe',
  email: 'jane@example.com',
  telefono: '8095551234',
  pais: 'República Dominicana',
  fuente: 'LinkedIn',
  englishLevel: 'B2',
  speedtestMbps: 50,
  fechaPostulacion: new Date().toISOString(),
};

function postRequest(body: unknown) {
  return new Request('http://localhost/api/v1/recruitment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

type TxMock = {
  candidateCreate: ReturnType<typeof vi.fn>;
  candidateFindFirst: ReturnType<typeof vi.fn>;
  profileFindMany: ReturnType<typeof vi.fn>;
  rbacFindFirst: ReturnType<typeof vi.fn>;
  interpreterFindFirst: ReturnType<typeof vi.fn>;
  applicationCreate: ReturnType<typeof vi.fn>;
  eventCreate: ReturnType<typeof vi.fn>;
};

function installTx(candidateResult: unknown = null): TxMock {
  const tx: TxMock = {
    candidateCreate: vi.fn().mockResolvedValue(candidateResult),
    candidateFindFirst: vi.fn().mockResolvedValue(null),
    profileFindMany: vi.fn().mockResolvedValue([]),
    rbacFindFirst: vi.fn().mockResolvedValue(null),
    interpreterFindFirst: vi.fn().mockResolvedValue(null),
    applicationCreate: vi.fn().mockResolvedValue({ id: 900 }),
    eventCreate: vi.fn().mockResolvedValue({}),
  };
  (prisma.$transaction as any).mockImplementation(async (cb: any) =>
    cb({
      recruitmentCandidate: { create: tx.candidateCreate, findFirst: tx.candidateFindFirst },
      userProfile: { findMany: tx.profileFindMany },
      rbacUser: { findFirst: tx.rbacFindFirst },
      interpreter: { findFirst: tx.interpreterFindFirst },
      recruitmentApplication: { create: tx.applicationCreate },
      recruitmentEvent: { create: tx.eventCreate },
    })
  );
  return tx;
}

describe('/api/v1/recruitment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockReset();
    (guardApiAuth as any).mockResolvedValue(null);
    (resolveApiActor as any).mockResolvedValue(adminActor);
  });

  describe('authorization', () => {
    it('GET returns the guard response when unauthenticated', async () => {
      (guardApiAuth as any).mockResolvedValue(
        Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
      );

      const res = await GET(new Request('http://localhost/api/v1/recruitment'));

      expect(res.status).toBe(401);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(res.headers.get('Vary')).toContain('Authorization');
      expect(prisma.recruitmentCandidate.findMany).not.toHaveBeenCalled();
    });

    it('POST returns the guard response for a non-admin', async () => {
      (guardApiAuth as any).mockResolvedValue(
        Response.json({ success: false, error: 'Forbidden' }, { status: 403 })
      );

      const res = await POST(postRequest(validBody));

      expect(res.status).toBe(403);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(res.headers.get('Vary')).toContain('Cookie');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('POST creation', () => {
    it('creates candidate + APPLIED application + event atomically', async () => {
      const created = { id: 41, name: 'Jane Doe', email: 'jane@example.com' };
      const tx = installTx(created);

      const res = await POST(postRequest(validBody));

      expect(res.status).toBe(201);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(res.headers.get('Vary')).toContain('Authorization');
      expect(await res.json()).toEqual(expect.objectContaining({ id: 41, email: 'jane@example.com' }));

      expect(tx.candidateCreate).toHaveBeenCalledTimes(1);
      expect(tx.applicationCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            candidateId: 41,
            status: 'APPLIED',
            currentStep: 'APPLICATION',
          }),
        })
      );
      expect(tx.eventCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            applicationId: 900,
            eventType: 'APPLICATION_CREATED',
            toStatus: 'APPLIED',
            actorType: 'admin',
            actorId: 'a1',
          }),
        })
      );
    });

    it('normalizes email and checks historical case variants before creation', async () => {
      const tx = installTx({ id: 41, email: 'jane@example.com' });
      const res = await POST(postRequest({ ...validBody, email: 'Jane@Example.com' }));
      expect(res.status).toBe(201);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
      expect(tx.candidateFindFirst).toHaveBeenCalledExactlyOnceWith({
        where: { email: { equals: 'jane@example.com', mode: 'insensitive' } }, select: { id: true },
      });
      expect(tx.candidateCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ email: 'jane@example.com' }) }));
    });

    it.each(['profile', 'rbac', 'interpreter', 'ambiguous', 'duplicate'])('blocks %s collisions without candidate, application or event writes', async kind => {
      const tx = installTx();
      const profile = { id: 'p1', email: 'jane@example.com', role: 'candidate', interpreterId: null, onboardingComplete: false };
      if (kind === 'profile') tx.profileFindMany.mockResolvedValue([{ ...profile, role: 'interpreter', interpreterId: 42 }]);
      if (kind === 'rbac') tx.rbacFindFirst.mockResolvedValue({ id: 'r1' });
      if (kind === 'interpreter') tx.interpreterFindFirst.mockResolvedValue({ id: 42 });
      if (kind === 'ambiguous') tx.profileFindMany.mockResolvedValue([profile, { ...profile, id: 'p2' }]);
      if (kind === 'duplicate') tx.candidateFindFirst.mockResolvedValue({ id: 7 });
      const res = await POST(postRequest(validBody));
      expect(res.status).toBe(409);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(tx.candidateCreate).not.toHaveBeenCalled();
      expect(tx.applicationCreate).not.toHaveBeenCalled();
      expect(tx.eventCreate).not.toHaveBeenCalled();
    });

    it('accepts an existing compatible candidate profile without mutating it', async () => {
      const tx = installTx({ id: 41, email: 'jane@example.com' });
      tx.profileFindMany.mockResolvedValue([{ id: 'p1', email: 'jane@example.com', role: 'candidate', interpreterId: null, onboardingComplete: false }]);
      expect((await POST(postRequest(validBody))).status).toBe(201);
      expect(tx.candidateCreate).toHaveBeenCalledOnce();
    });

    it.each([{ actor: null, status: 401 }, { actor: { ...adminActor, role: 'interpreter' }, status: 403 }])(
      'denies missing or inconsistent audit identity before any transaction', async ({ actor, status }) => {
        vi.mocked(resolveApiActor).mockResolvedValueOnce(actor as never);
        expect((await POST(postRequest(validBody))).status).toBe(status);
        expect(prisma.$transaction).not.toHaveBeenCalled();
      },
    );

    it('returns a private conflict response when serialization fails', async () => {
      vi.mocked(prisma.$transaction).mockRejectedValueOnce({ code: 'P2034' });
      const res = await POST(postRequest(validBody));
      expect(res.status).toBe(409);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    });

    it('rejects an invalid payload with 400 and creates nothing', async () => {
      const res = await POST(postRequest({ ...validBody, email: 'not-an-email' }));

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('Validation failed');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('returns 409 on a duplicate email (P2002)', async () => {
      (prisma.$transaction as any).mockRejectedValue({ code: 'P2002' });

      const res = await POST(postRequest(validBody));

      expect(res.status).toBe(409);
      expect(await res.json()).toEqual(
        expect.objectContaining({ success: false, error: 'Candidate with this email already exists.' })
      );
    });

    it('never returns or logs private database diagnostics when creation fails', async () => {
      const message = 'postgresql://private:PRIVATE_PASSWORD@internal.invalid/recruitment';
      (prisma.$transaction as any).mockRejectedValueOnce(new Error(message));
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const res = await POST(postRequest(validBody));
        const body = await res.json();
        expect(res.status).toBe(500);
        expect(body).toMatchObject({ success: false, error: 'Unable to create candidate' });
        expect(JSON.stringify(body)).not.toContain('PRIVATE_PASSWORD');
        expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_PASSWORD');
        expect(log).toHaveBeenCalledWith('Error creating candidate:', 'Error');
        expect(res.headers.get('Cache-Control')).toBe('private, no-store');
        expect(res.headers.get('Vary')).toContain('Cookie');
      } finally {
        log.mockRestore();
      }
    });

    it('falls back to the generic message on unexpected errors', async () => {
      (prisma.$transaction as any).mockRejectedValue(new Error('boom'));

      const res = await POST(postRequest(validBody));

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual(expect.objectContaining({ success: false }));
    });
  });

  describe('GET listing', () => {
    it('returns generic private errors when the candidate listing query fails', async () => {
      const message = 'PRIVATE_DB_TOKEN https://storage.internal.invalid/path';
      (prisma.recruitmentCandidate.findMany as any).mockRejectedValueOnce(new Error(message));
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const res = await GET(new Request('http://localhost/api/v1/recruitment'));
        const body = await res.json();
        expect(res.status).toBe(500);
        expect(body).toMatchObject({ success: false, error: 'Unable to fetch candidates' });
        expect(JSON.stringify(body)).not.toContain('PRIVATE_DB_TOKEN');
        expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_DB_TOKEN');
        expect(log).toHaveBeenCalledWith('Error fetching candidates:', 'Error');
        expect(res.headers.get('Cache-Control')).toBe('private, no-store');
        expect(res.headers.get('Vary')).toContain('Authorization');
      } finally {
        log.mockRestore();
      }
    });

    it('filters candidates by the canonical application status', async () => {
      (prisma.recruitmentCandidate.findMany as any).mockResolvedValue([]);

      const res = await GET(new Request('http://localhost/api/v1/recruitment?status=APPLIED'));

      expect(res.status).toBe(200);
      expect(prisma.recruitmentCandidate.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ applications: { some: { status: 'APPLIED' } } }),
        })
      );
    });

    it('rejects an unknown status filter with 400 and does not query', async () => {
      const res = await GET(new Request('http://localhost/api/v1/recruitment?status=Aplicante'));

      expect(res.status).toBe(400);
      expect(prisma.recruitmentCandidate.findMany).not.toHaveBeenCalled();
    });
  });
});
