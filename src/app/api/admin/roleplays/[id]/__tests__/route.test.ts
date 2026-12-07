// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/auth/actions', () => ({
  validateAction: vi.fn(),
}));

vi.mock('@/lib/api-auth', () => ({
  actorFromBearer: vi.fn(),
}));

const m=vi.hoisted(()=>({
  findUnique:vi.fn(),updateMany:vi.fn(),queryRaw:vi.fn(),transaction:vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({
  default: {
    roleplaySession: { findUnique: m.findUnique, updateMany: m.updateMany },
    $transaction: m.transaction,
  },
}));

import { PATCH } from '../route';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import prisma from '@/lib/prisma';

const adminAuth = {
  user: { userId: 'a1', email: 'admin@x.com', role: 'admin', interpreterId: null, profileId: 'a1' },
  profile: { userId: 'a1', email: 'admin@x.com', role: 'admin', interpreterId: null, profileId: 'a1' },
};

function context(id = 'sess-1') {
  return { params: Promise.resolve({ id }) } as any;
}

function request(authorization?: string) {
  return new Request('http://localhost/api/admin/roleplays/sess-1', {
    method: 'PATCH',
    headers: authorization ? { authorization } : {},
  }) as any;
}

describe('PATCH /api/admin/roleplays/[id] (cancel)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (validateAction as any).mockResolvedValue(adminAuth);
    m.findUnique.mockReset().mockResolvedValue({id:'sess-1',status:'INVITED',recruitmentCandidateId:5,interpreterId:null});
    m.queryRaw.mockReset().mockResolvedValue([{locked:1}]);
    m.transaction.mockReset().mockImplementation(async cb=>cb({
      roleplaySession:{findUnique:m.findUnique,updateMany:m.updateMany},$queryRaw:m.queryRaw,
    }));
    (prisma.roleplaySession.updateMany as any).mockResolvedValue({ count: 1 });
  });

  it('rejects a non-admin without touching the session', async () => {
    (validateAction as any).mockResolvedValue({ error: 'Access denied', code: 'UNAUTHORIZED' });

    const res = await PATCH(request(), context());

    expect(res.status).toBe(403);
    expect(prisma.roleplaySession.findUnique).not.toHaveBeenCalled();
    expect(prisma.roleplaySession.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ['interpreter', { userId: 'interpreter-user', role: 'interpreter' }],
    ['different admin', { userId: 'other-admin', role: 'admin' }],
    ['invalid token', null],
  ])('denies mixed identities (%s) before reading or cancelling a session', async (_case, bearerActor) => {
    (actorFromBearer as any).mockResolvedValue(bearerActor);
    const res = await PATCH(request('Bearer explicit-user-token'), context());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Forbidden');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Vary')).toContain('Cookie');
    expect(prisma.roleplaySession.findUnique).not.toHaveBeenCalled();
    expect(prisma.roleplaySession.updateMany).not.toHaveBeenCalled();
  });

  it('allows a Bearer token only if it is verified as the same admin cookie actor', async () => {
    (actorFromBearer as any).mockResolvedValue({ userId: 'a1', role: 'admin' });
    const res = await PATCH(request('Bearer same-admin-token'), context());
    expect(res.status).toBe(200);
    expect(prisma.roleplaySession.updateMany).toHaveBeenCalledOnce();
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('keeps cancelled session details private, even with a cookie-only admin', async () => {
    const res = await PATCH(request(), context());
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Vary')).toContain('Cookie');
  });

  it('rejects an empty id', async () => {
    const res = await PATCH(request(), context('   '));

    expect(res.status).toBe(400);
    expect(prisma.roleplaySession.findUnique).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown session', async () => {
    (prisma.roleplaySession.findUnique as any).mockResolvedValue(null);

    const res = await PATCH(request(), context());

    expect(res.status).toBe(404);
    expect(prisma.roleplaySession.updateMany).not.toHaveBeenCalled();
  });

  it('cancels a live session', async () => {
    const res = await PATCH(request(), context());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true, data: { sessionId: 'sess-1', status: 'CANCELLED' } });
    expect(prisma.roleplaySession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'sess-1', status: 'INVITED', recruitmentCandidateId:5,interpreterId:null }, data: { status: 'CANCELLED' } })
    );
  });

  it('locks the candidate before rereading and updating the session',async()=>{
    expect((await PATCH(request(),context())).status).toBe(200);
    expect(m.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:'ReadCommitted'});
    expect(m.queryRaw.mock.calls[0][1]).toBe('roleplay:candidate:5');
    expect(m.findUnique.mock.invocationCallOrder[0]).toBeLessThan(m.queryRaw.mock.invocationCallOrder[0]);
    expect(m.queryRaw.mock.invocationCallOrder[0]).toBeLessThan(m.findUnique.mock.invocationCallOrder[1]);
    expect(m.findUnique.mock.invocationCallOrder[1]).toBeLessThan(m.updateMany.mock.invocationCallOrder[0]);
  });
  it.each([
    null,{id:'sess-1',status:'INVITED',recruitmentCandidateId:6,interpreterId:null},
    {id:'sess-1',status:'INVITED',recruitmentCandidateId:5,interpreterId:9},
    {id:'sess-1',status:'EVALUATED',recruitmentCandidateId:5,interpreterId:null},
  ].map(current=>({current})))('rejects a changed session after acquiring the lock %#',async({current})=>{
    m.findUnique.mockResolvedValueOnce({id:'sess-1',status:'INVITED',recruitmentCandidateId:5,interpreterId:null}).mockResolvedValueOnce(current);
    expect((await PATCH(request(),context())).status).toBe(409);
    expect(m.updateMany).not.toHaveBeenCalled();
  });
  it('fails closed if the recipient lock result is invalid',async()=>{
    m.queryRaw.mockResolvedValueOnce([]);
    expect((await PATCH(request(),context())).status).toBe(409);
    expect(m.findUnique).toHaveBeenCalledOnce();
    expect(m.updateMany).not.toHaveBeenCalled();
  });
  it('preserves interpreter-only cancellation without taking a candidate lock',async()=>{
    m.findUnique.mockResolvedValue({id:'sess-1',status:'INVITED',recruitmentCandidateId:null,interpreterId:9});
    expect((await PATCH(request(),context())).status).toBe(200);
    expect(m.queryRaw).not.toHaveBeenCalled();
    expect(m.updateMany).toHaveBeenCalledWith({where:{id:'sess-1',status:'INVITED',recruitmentCandidateId:null,interpreterId:9},data:{status:'CANCELLED'}});
  });

  it('returns idempotent success if another cancellation commits while waiting',async()=>{
    m.findUnique.mockResolvedValueOnce({id:'sess-1',status:'INVITED',recruitmentCandidateId:5,interpreterId:null})
      .mockResolvedValueOnce({id:'sess-1',status:'CANCELLED',recruitmentCandidateId:5,interpreterId:null});
    const res=await PATCH(request(),context());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({success:true,data:{sessionId:'sess-1',status:'CANCELLED'}});
    expect(m.updateMany).not.toHaveBeenCalled();
  });
  it('does not read or update session after a failed recipient lock',async()=>{
    m.queryRaw.mockRejectedValueOnce(new Error('Synthetic transaction lock failure'));
    const log=vi.spyOn(console,'error').mockImplementation(()=>{});
    try{
      const res=await PATCH(request(),context());
      expect(res.status).toBe(500);
      expect(m.findUnique).toHaveBeenCalledOnce();
      expect(m.updateMany).not.toHaveBeenCalled();
      expect(JSON.stringify(await res.json())).not.toContain('Synthetic transaction lock failure');
    }finally{log.mockRestore();}
  });

  it('is idempotent for an already cancelled session', async () => {
    (prisma.roleplaySession.findUnique as any).mockResolvedValue({ id: 'sess-1', status: 'CANCELLED', recruitmentCandidateId:5,interpreterId:null });

    const res = await PATCH(request(), context());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.status).toBe('CANCELLED');
    expect(prisma.roleplaySession.updateMany).not.toHaveBeenCalled();
  });

  it('refuses to cancel an expired session', async () => {
    (prisma.roleplaySession.findUnique as any).mockResolvedValue({ id: 'sess-1', status: 'EXPIRED', recruitmentCandidateId:5,interpreterId:null });

    const res = await PATCH(request(), context());

    expect(res.status).toBe(409);
    expect(prisma.roleplaySession.updateMany).not.toHaveBeenCalled();
  });

  it('returns conflict if the session changes before cancellation', async () => {
    (prisma.roleplaySession.updateMany as any).mockResolvedValue({ count: 0 });
    const res = await PATCH(request(), context());
    expect(res.status).toBe(409);
  });

  it('redacts provider connection details in a failed cancellation and its server logs', async () => {
    const secret = 'postgresql://private:password@internal.invalid/roleplays';
    (prisma.roleplaySession.updateMany as any).mockRejectedValue(new Error(secret));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await PATCH(request(), context());
      const body = await res.json();
      expect(res.status).toBe(500);
      expect(body.error).toBe('Failed to cancel roleplay');
      expect(JSON.stringify(body)).not.toContain('password');
      expect(JSON.stringify(log.mock.calls)).not.toContain('password');
      expect(JSON.stringify(log.mock.calls)).not.toContain('internal.invalid');
      expect(log).toHaveBeenCalledWith('Cancel Roleplay API Error:', 'Error');
    } finally {
      log.mockRestore();
    }
  });

  it('does not log a secret injected into an exception name', async () => {
    const injected = new Error('Database failure');
    injected.name = 'Bearer_PRIVATE_CANCEL_TOKEN';
    (prisma.roleplaySession.findUnique as any).mockRejectedValue(injected);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await PATCH(request(), context());
      expect(res.status).toBe(500);
      expect(JSON.stringify(log.mock.calls)).not.toContain('Bearer_PRIVATE_CANCEL_TOKEN');
      expect(log).toHaveBeenCalledWith('Cancel Roleplay API Error:', 'Error');
    } finally {
      log.mockRestore();
    }
  });
});
