// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth/actions', () => ({ validateAction: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({ actorFromBearer: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  default: {
    interpreter: { findMany: vi.fn() },
    recruitmentCandidate: { findMany: vi.fn() },
    roleplaySession: { findMany: vi.fn() },
  },
}));

import { GET } from './route';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import prisma from '@/lib/prisma';

describe('GET /api/admin/roleplays/eligibility', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(validateAction).mockResolvedValue({ user: {}, profile: {} } as never);
    vi.mocked(prisma.interpreter.findMany).mockResolvedValue([{ id: 10 }, { id: 11 }, { id: 12 }] as never);
    vi.mocked(prisma.roleplaySession.findMany).mockResolvedValue([{ interpreterId: 10 }, { interpreterId: 10 }, { interpreterId: 12 }] as never);
  });

  it.each([
    'participantType=selected-candidates',
    'participantType=selected-interpreters&participantId=1&participantId=1',
    'participantType=selected-candidates&participantId=abc',
    'participantType=all-candidates&participantId=1',
    'participantType=selected-interpreters&participantType=all-active-interpreters&participantId=1',
    'participantId=1',
  ])('rejects ambiguous or invalid selection without reading the directory: %s', async query=>{
    const response=await GET(new Request('http://localhost/api/admin/roleplays/eligibility?'+query));
    expect(response.status).toBe(400);
    expect(prisma.interpreter.findMany).not.toHaveBeenCalled();
    expect(prisma.recruitmentCandidate.findMany).not.toHaveBeenCalled();
    expect(prisma.roleplaySession.findMany).not.toHaveBeenCalled();
  });

  it('scopes interpreter group preview and counts blocked and unavailable IDs separately',async()=>{
    vi.mocked(prisma.interpreter.findMany).mockResolvedValue([{id:10},{id:11}] as never);
    const response=await GET(new Request('http://localhost/api/admin/roleplays/eligibility?participantType=selected-interpreters&participantId=19&participantId=11&participantId=10'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(prisma.interpreter.findMany).toHaveBeenCalledWith({where:{status:'Activo',id:{in:[10,11,19]}},select:{id:true},orderBy:{id:'asc'}});
    expect(prisma.roleplaySession.findMany).toHaveBeenCalledWith({where:{interpreterId:{in:[10,11]},recruitmentCandidateId:null,status:{in:expect.arrayContaining(['DRAFT','PASSED'])}},select:{interpreterId:true}});
    expect((await response.json()).data).toEqual({requestedCount:3,activeCount:2,eligibleCount:1,skippedCount:1,unavailableCount:1,recipients:[{id:10,status:'blocked'},{id:11,status:'eligible'},{id:19,status:'unavailable'}]});
  });

  it('restricts candidate group preview to open applications and candidate-owned sessions',async()=>{
    vi.mocked(prisma.recruitmentCandidate.findMany).mockResolvedValue([{id:2},{id:5}] as never);
    vi.mocked(prisma.roleplaySession.findMany).mockResolvedValue([{recruitmentCandidateId:5}] as never);
    const response=await GET(new Request('http://localhost/api/admin/roleplays/eligibility?participantType=selected-candidates&participantId=5&participantId=2&participantId=8'));
    expect(response.status).toBe(200);
    expect(prisma.recruitmentCandidate.findMany).toHaveBeenCalledWith({where:{id:{in:[2,5,8]},applications:{some:{status:{notIn:['HIRED','REJECTED','WITHDRAWN','EXPIRED']}}}},select:{id:true},orderBy:{id:'asc'}});
    expect(prisma.interpreter.findMany).not.toHaveBeenCalled();
    expect(prisma.roleplaySession.findMany).toHaveBeenCalledWith({where:{recruitmentCandidateId:{in:[2,5]},status:{in:expect.arrayContaining(['DRAFT'])}},select:{recruitmentCandidateId:true}});
    expect((await response.json()).data).toEqual({requestedCount:3,activeCount:2,eligibleCount:1,skippedCount:1,unavailableCount:1,recipients:[{id:2,status:'eligible'},{id:5,status:'blocked'},{id:8,status:'unavailable'}]});
  });

  it('requires admin access before reading any roleplay data', async () => {
    vi.mocked(validateAction).mockResolvedValue({ error: 'Forbidden' } as never);
    const response = await GET(new Request('http://localhost/api/admin/roleplays/eligibility'));
    expect(response.status).toBe(403);
    expect(prisma.interpreter.findMany).not.toHaveBeenCalled();
    expect(prisma.roleplaySession.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ['interpreter', { userId: 'interpreter-1', role: 'interpreter' }],
    ['another admin', { userId: 'admin-other', role: 'admin' }],
    ['invalid Bearer', null],
  ])('denies eligibility reads for %s Bearer with an admin cookie', async (_label, bearer) => {
    vi.mocked(validateAction).mockResolvedValue({ user: { userId: 'admin-1' }, profile: {} } as never);
    vi.mocked(actorFromBearer).mockResolvedValue(bearer as never);
    const req = new Request('http://localhost/api/admin/roleplays/eligibility', {
      headers: { Authorization: 'Bearer explicit-credential' },
    });
    const res = await GET(req);
    expect(res.status).toBe(403);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(prisma.interpreter.findMany).not.toHaveBeenCalled();
    expect(prisma.roleplaySession.findMany).not.toHaveBeenCalled();
  });

  it('accepts matching Bearer and cookie admin to calculate eligibility', async () => {
    vi.mocked(validateAction).mockResolvedValue({ user: { userId: 'admin-1' }, profile: {} } as never);
    vi.mocked(actorFromBearer).mockResolvedValue({ userId: 'admin-1', role: 'admin' } as never);
    const req = new Request('http://localhost/api/admin/roleplays/eligibility', {
      headers: { Authorization: 'Bearer verified-admin' },
    });
    expect((await GET(req)).status).toBe(200);
    expect(prisma.interpreter.findMany).toHaveBeenCalledOnce();
  });

  it('counts each blocked active interpreter only once', async () => {
    const response = await GET(new Request('http://localhost/api/admin/roleplays/eligibility'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      success: true,
      data: { activeCount: 3, eligibleCount: 1, skippedCount: 2 },
    });
    expect(prisma.interpreter.findMany).toHaveBeenCalledWith({
      where: { status: 'Activo' }, select: { id: true }, orderBy: { id: 'asc' },
    });
    expect(prisma.roleplaySession.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          interpreterId: { in: [10, 11, 12] },
          recruitmentCandidateId: null,
          status: { in: expect.arrayContaining(['DRAFT', 'INVITED', 'PASSED']) },
        }),
        select: { interpreterId: true },
      }),
    );
  });

  it('does not count candidate recruitment history as an interpreter blocking attempt', async () => {
    // Database returns only interpreter-owned records when recruitmentCandidateId is null.
    vi.mocked(prisma.roleplaySession.findMany).mockResolvedValue([] as never);
    const response = await GET(new Request('http://localhost/api/admin/roleplays/eligibility'));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      activeCount: 3, eligibleCount: 3, skippedCount: 0,
    });
    expect(prisma.roleplaySession.findMany).toHaveBeenCalledWith({
      where: {
        interpreterId: { in: [10, 11, 12] },
        recruitmentCandidateId: null,
        status: { in: expect.arrayContaining(['DRAFT', 'INVITED', 'PASSED']) },
      },
      select: { interpreterId: true },
    });
  });

  it('returns zero counts without querying sessions when nobody is active', async () => {
    vi.mocked(prisma.interpreter.findMany).mockResolvedValue([] as never);
    const response = await GET(new Request('http://localhost/api/admin/roleplays/eligibility'));
    expect(await response.json()).toEqual({
      success: true,
      data: { activeCount: 0, eligibleCount: 0, skippedCount: 0 },
    });
    expect(prisma.roleplaySession.findMany).not.toHaveBeenCalled();
  });

  it('redacts private database diagnostics from eligibility errors and logs', async () => {
    const error = new Error('connection-string:PRIVATE_DATABASE_SECRET');
    error.name = 'PRIVATE_PROVIDER_TOKEN';
    vi.mocked(prisma.interpreter.findMany).mockRejectedValueOnce(error);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await GET(new Request('http://localhost/api/admin/roleplays/eligibility'));
      const body = await response.json();
      expect(response.status).toBe(500);
      expect(JSON.stringify(body)).not.toContain('PRIVATE_DATABASE_SECRET');
      expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_DATABASE_SECRET');
      expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_PROVIDER_TOKEN');
      expect(log).toHaveBeenCalledWith('Get Roleplay Eligibility Error:', 'Error');
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(response.headers.get('Vary')).toBe('Cookie, Authorization');
    } finally {
      log.mockRestore();
    }
  });
  it('counts only candidate-owned blocking sessions for the open application preview', async () => {
    vi.mocked(prisma.recruitmentCandidate.findMany).mockResolvedValue([{ id: 31 }, { id: 32 }, { id: 33 }] as never);
    vi.mocked(prisma.roleplaySession.findMany).mockResolvedValue([{ recruitmentCandidateId: 31 }, { recruitmentCandidateId: 31 }] as never);
    const response = await GET(new Request('http://localhost/api/admin/roleplays/eligibility?participantType=all-candidates'));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ activeCount: 3, eligibleCount: 2, skippedCount: 1 });
    expect(prisma.interpreter.findMany).not.toHaveBeenCalled();
    expect(prisma.recruitmentCandidate.findMany).toHaveBeenCalledWith({
      where: { applications: { some: { status: { notIn: ['HIRED', 'REJECTED', 'WITHDRAWN', 'EXPIRED'] } } } },
      select: { id: true }, orderBy: { id: 'asc' },
    });
    expect(prisma.roleplaySession.findMany).toHaveBeenCalledWith({
      where: { recruitmentCandidateId: { in: [31, 32, 33] }, status: { in: expect.arrayContaining(['DRAFT', 'INVITED', 'PASSED']) } },
      select: { recruitmentCandidateId: true },
    });
  });

  it('does not read candidates when admin authentication fails', async () => {
    vi.mocked(validateAction).mockResolvedValue({ error: 'Forbidden' } as never);
    const response = await GET(new Request('http://localhost/api/admin/roleplays/eligibility?participantType=all-candidates'));
    expect(response.status).toBe(403);
    expect(prisma.recruitmentCandidate.findMany).not.toHaveBeenCalled();
  });
});
