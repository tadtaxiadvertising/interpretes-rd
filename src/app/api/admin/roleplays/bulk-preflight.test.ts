// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { blockingAssignmentStatuses } from '@/lib/roleplay-assignment-ownership';

const mocks = vi.hoisted(() => ({
  activeInterpreters: vi.fn(),
  openCandidates: vi.fn(),
  findInterpreter: vi.fn(),
  existingSessions: vi.fn(),
  transaction: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  default: {
    interpreter: { findMany: mocks.activeInterpreters, findUnique: mocks.findInterpreter },
    recruitmentCandidate: { findMany: mocks.openCandidates },
    roleplaySession: { findMany: mocks.existingSessions },
    $transaction: mocks.transaction,
  },
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    storage: {
      from: vi.fn(() => ({
        upload: mocks.upload,
        remove: mocks.remove,
        getPublicUrl: (path: string) => ({
          data: { publicUrl: `https://storage.example/roleplay-audio/${path}` },
        }),
      })),
    },
  })),
}));

vi.mock('@/lib/auth/actions', () => ({
  validateAction: vi.fn(async () => ({ user: { userId: 'admin-ci' } })),
}));
vi.mock('@/lib/api-auth', () => ({ actorFromBearer: vi.fn() }));

import { POST } from './route';

function bulkRequest(count = 1, participantType = 'all-active-interpreters', selectedIds: string[] = []): NextRequest {
  const form = new FormData();
  form.set('participantType', participantType);
  selectedIds.forEach(id=>form.append('selectedParticipantId',id));
  form.set('scenarios', JSON.stringify(Array.from({ length: count }, (_, index) => ({
    title: `Consulta de prueba ${index + 1}`,
    durationLimitSec: 120,
    scriptPrompt: '',
  }))));
  for (let index = 0; index < count; index++) {
    form.append('scenarioAudios', new File(['ID3'], `consulta-${index}.mp3`, { type: 'audio/mpeg' }));
  }
  // Use a real Request stream, just like Next.js, so the multipart byte
  // limit is exercised instead of bypassed by a formData-only stub.
  return new Request('http://localhost/api/admin/roleplays', {
    method: 'POST', body: form,
  }) as NextRequest;
}

function singleInterpreterRequest(count = 1): NextRequest {
  const form = new FormData();
  form.set('participantType', 'interpreter');
  form.set('participantId', '11');
  form.set('scenarios', JSON.stringify(Array.from({ length: count }, (_, index) => ({
    title: `Consulta individual ${index + 1}`,
    durationLimitSec: 120,
    scriptPrompt: '',
  }))));
  for (let index = 0; index < count; index++) {
    form.append('scenarioAudios', new File(['ID3'], `individual-${index}.mp3`, { type: 'audio/mpeg' }));
  }
  // Use a real Request stream, just like Next.js, so the multipart byte
  // limit is exercised instead of bypassed by a formData-only stub.
  return new Request('http://localhost/api/admin/roleplays', {
    method: 'POST', body: form,
  }) as NextRequest;
}

describe('bulk roleplay creation: avoid unnecessary storage uploads', () => {
  beforeEach(() => {
    // Keep the authentication mock implementation while clearing call history.
    vi.clearAllMocks();
    mocks.activeInterpreters.mockResolvedValue([{ id: 11 }, { id: 22 }]);
    mocks.openCandidates.mockResolvedValue([{ id: 31 }, { id: 32 }]);
    mocks.remove.mockResolvedValue({ error: null });
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('does not publish custom groups unless explicitly enabled',async()=>{
    vi.stubEnv('ROLEPLAY_CUSTOM_GROUP_PUBLICATION_ENABLED','false');
    const response=await POST(bulkRequest(1,'selected-candidates',['31']));
    expect(response.status).toBe(503);
    expect(mocks.openCandidates).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it.each([
    {type:'selected-candidates',ids:[]},
    {type:'selected-interpreters',ids:['11','11']},
    {type:'selected-candidates',ids:['0']},
    {type:'all-candidates',ids:['31']},
    {type:'all-active-interpreters',ids:['11']},
    {type:'selected-interpreters',ids:Array.from({length:51},(_,i)=>String(i+1))},
  ])('rejects invalid or ambiguous custom group $type',async({type,ids})=>{
    vi.stubEnv('ROLEPLAY_CUSTOM_GROUP_PUBLICATION_ENABLED','true');
    const response=await POST(bulkRequest(1,type,ids));
    expect(response.status).toBe(400);
    expect(mocks.openCandidates).not.toHaveBeenCalled();
    expect(mocks.activeInterpreters).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('does not expand a selected interpreter group or upload when the selected person is blocked',async()=>{
    vi.stubEnv('ROLEPLAY_CUSTOM_GROUP_PUBLICATION_ENABLED','true');
    mocks.activeInterpreters.mockResolvedValue([{id:11},{id:22}]);
    mocks.existingSessions.mockResolvedValue([{interpreterId:11}]);
    const response=await POST(bulkRequest(1,'selected-interpreters',['11']));
    expect(response.status).toBe(409);
    expect((await response.json())).toMatchObject({requestedCount:1,skippedCount:1,unavailableCount:0});
    expect(mocks.activeInterpreters).toHaveBeenCalledWith({where:{status:'Activo',id:{in:[11]}},select:{id:true},orderBy:{id:'asc'}});
    expect(mocks.existingSessions).toHaveBeenCalledWith({where:{interpreterId:{in:[11]},recruitmentCandidateId:null,status:{in:blockingAssignmentStatuses(true)}},select:{interpreterId:true}});
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('publishes only selected eligible candidates, shares audio, and counts unavailable recipients',async()=>{
    vi.stubEnv('ROLEPLAY_CUSTOM_GROUP_PUBLICATION_ENABLED','true');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://storage.example');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','test-only');
    mocks.openCandidates.mockResolvedValue([{id:32},{id:31},{id:99}]);
    mocks.existingSessions.mockResolvedValue([]);
    mocks.upload.mockResolvedValue({error:null});
    const create=vi.fn().mockResolvedValueOnce({id:'selected-31'}).mockResolvedValueOnce({id:'selected-32'});
    const accessCreate=vi.fn().mockResolvedValue({});
    const lookup=vi.fn().mockResolvedValueOnce({id:31}).mockResolvedValueOnce({id:32});
    const tx={
      $queryRaw:vi.fn().mockResolvedValue([{locked:1}]),
      recruitmentCandidate:{findFirst:lookup},
      roleplaySession:{findFirst:vi.fn().mockResolvedValue(null),create},
      roleplayAccess:{create:accessCreate},
    };
    mocks.transaction.mockImplementationOnce(async callback=>callback(tx));
    const response=await POST(bulkRequest(1,'selected-candidates',['33','32','31']));
    expect(response.status,await response.clone().text()).toBe(200);
    expect((await response.json()).data).toMatchObject({bulk:true,requestedCount:3,createdCount:2,skippedCount:0,unavailableCount:1,sessionIds:['selected-31','selected-32']});
    expect(mocks.openCandidates).toHaveBeenCalledWith({where:{applications:{some:{status:{notIn:['HIRED','REJECTED','WITHDRAWN','EXPIRED']}}},id:{in:[31,32,33]}},select:{id:true},orderBy:{id:'asc'}});
    expect(mocks.upload).toHaveBeenCalledOnce();
    expect(create.mock.calls.map(call=>call[0].data.recruitmentCandidateId)).toEqual([31,32]);
    expect(create.mock.calls[0][0].data.baseAudioUrl).toBe(create.mock.calls[1][0].data.baseAudioUrl);
    expect(accessCreate).toHaveBeenCalledTimes(2);
    expect(lookup.mock.calls.map(call=>call[0].where.id)).toEqual([31,32]);
  });

  it('rejects oversized declared batches before parsing or touching the database', async () => {
    // The declared length alone triggers the preflight; no body is sent so
    // the test does not leave an unconsumed stream behind.
    const req = new Request('http://localhost/api/admin/roleplays', {
      method: 'POST',
      headers: {
        'content-length': String(25 * 15 * 1024 * 1024 + 2 * 1024 * 1024 + 1),
      },
    });
    const res = await POST(req);
    expect(res.status).toBe(413);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await res.json()).error).toContain('lote de audio');
    expect(mocks.activeInterpreters).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('parses all 25 small clips and reaches eligibility without blocking legitimate counts', async () => {
    mocks.existingSessions.mockResolvedValue([{ interpreterId: 11 }, { interpreterId: 22 }]);
    const req = bulkRequest(25);
    req.headers.delete('content-length');
    const response = await POST(req);
    expect(response.status, await response.clone().text()).toBe(409);
    expect((await response.json()).skippedCount).toBe(2);
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('returns 409 before storage configuration or writes when every active interpreter is blocked', async () => {
    mocks.existingSessions.mockResolvedValue([
      { interpreterId: 11 }, { interpreterId: 22 },
      { interpreterId: 11 }, // Multiple historical sessions must not double count.
    ]);

    const response = await POST(bulkRequest());
    expect(response.status, await response.clone().text()).toBe(409);
    const data = await response.json();
    expect(data).toMatchObject({
      success: false,
      skippedCount: 2,
      error: 'All active interpreters already have a draft or existing roleplay session',
    });
    expect(mocks.existingSessions).toHaveBeenCalledWith({
      where: {
        interpreterId: { in: [11, 22] },
        recruitmentCandidateId: null,
        status: { in: blockingAssignmentStatuses(true) },
      },
      select: { interpreterId: true },
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('does not falsely reject the batch when even one interpreter remains eligible', async () => {
    mocks.existingSessions.mockResolvedValue([{ interpreterId: 11 }]);

    const response = await POST(bulkRequest());
    // Once the eligibility preflight passes, missing storage config is the
    // next expected error. No transaction or writes occur in this test.
    expect(response.status, await response.clone().text()).toBe(503);
    expect(await response.json()).toMatchObject({
      success: false,
      error: 'Storage is not configured',
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('reclaims individual upload attempts after draft reservation but before publishing', async () => {
    vi.stubEnv('FRONTEND_ORIGIN', 'https://interpretes.rd.ibusiness.com.do');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://storage.example');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only');
    mocks.findInterpreter.mockResolvedValue({ id: 11 });
    mocks.transaction.mockResolvedValueOnce({
      conflict: null,
      session: { id: 'draft-ci', updatedAt: new Date() },
    });
    mocks.upload.mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: 'Upload rejected' } });

    const response = await POST(singleInterpreterRequest(2));
    expect(response.status, await response.clone().text()).toBe(500);
    expect(mocks.transaction).toHaveBeenCalledOnce(); // Reserving the draft is not publishing.
    expect(mocks.remove).toHaveBeenCalledOnce();
    const removed = mocks.remove.mock.calls[0][0] as string[];
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatch(/^base\/draft-ci\/upload-[a-f0-9-]+\/0\.mp3$/);
  });

  it('reclaims successful uploads when the next audio fails before any publishing transaction', async () => {
    mocks.existingSessions.mockResolvedValue([]);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://storage.example');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only');
    mocks.upload.mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: 'Temporary storage failure' } });

    const response = await POST(bulkRequest(2));
    expect(response.status, await response.clone().text()).toBe(500);
    expect(await response.json()).toMatchObject({
      success: false,
      error: 'No fue posible subir un audio. Revisa el archivo e inténtalo de nuevo.',
    });
    expect(mocks.upload).toHaveBeenCalledTimes(2);
    expect(mocks.remove).toHaveBeenCalledOnce();
    const removedPaths = mocks.remove.mock.calls[0][0] as string[];
    expect(removedPaths).toHaveLength(1);
    expect(removedPaths[0]).toMatch(/^base\/bulk-[a-f0-9-]+\/0\.mp3$/);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('never deletes uploaded audio when a publishing transaction may have committed', async () => {
    mocks.existingSessions.mockResolvedValue([]);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://storage.example');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only');
    mocks.upload.mockResolvedValueOnce({ error: null });
    mocks.transaction.mockRejectedValueOnce(new Error('Transaction acknowledgment lost'));

    const response = await POST(bulkRequest());
    expect(response.status, await response.clone().text()).toBe(500);
    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('preserves the upload error response if pre-commit cleanup itself fails', async () => {
    mocks.existingSessions.mockResolvedValue([]);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://storage.example');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only');
    mocks.upload.mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: 'Upload rejected' } });
    mocks.remove.mockRejectedValueOnce(new Error('Cleanup unavailable'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await POST(bulkRequest(2));
    expect(response.status, await response.clone().text()).toBe(500);
    expect(mocks.remove).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith('Roleplay pre-commit audio cleanup failed');
    log.mockRestore();
  });

  it('does not block an active interpreter on a legacy candidate-owned session', async () => {
    // The batch query filters recruitmentCandidateId: null; candidate-owned
    // historical sessions with interpreterId set must be excluded by the DB.
    mocks.existingSessions.mockResolvedValue([]);

    const response = await POST(bulkRequest());
    expect(response.status, await response.clone().text()).toBe(503);
    expect(mocks.existingSessions.mock.calls[0][0].where.recruitmentCandidateId).toBeNull();
  });
  it('skips all candidates with existing drafts or sessions before uploading', async () => {
    mocks.existingSessions.mockResolvedValue([{ recruitmentCandidateId: 31 }, { recruitmentCandidateId: 32 }]);
    const response = await POST(bulkRequest(1, 'all-candidates'));
    expect(response.status, await response.clone().text()).toBe(409);
    expect((await response.json()).skippedCount).toBe(2);
    expect(mocks.openCandidates).toHaveBeenCalledWith({
      where: { applications: { some: { status: { notIn: ['HIRED', 'REJECTED', 'WITHDRAWN', 'EXPIRED'] } } } },
      select: { id: true }, orderBy: { id: 'asc' },
    });
    expect(mocks.existingSessions).toHaveBeenCalledWith({
      where: { recruitmentCandidateId: { in: [31, 32] }, status: { in: blockingAssignmentStatuses(true) } },
      select: { recruitmentCandidateId: true },
    });
    expect(mocks.activeInterpreters).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('prepares separate candidate-owned sessions and access records sharing one audio upload', async () => {
    mocks.existingSessions.mockResolvedValue([]);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://storage.example');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only');
    mocks.upload.mockResolvedValue({ error: null });
    const create = vi.fn().mockResolvedValueOnce({ id: 'candidate-31' }).mockResolvedValueOnce({ id: 'candidate-32' });
    const accessCreate = vi.fn().mockResolvedValue({});
    const lookup = vi.fn().mockResolvedValueOnce({ id: 31 }).mockResolvedValueOnce({ id: 32 });
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ locked: 1 }]),
      recruitmentCandidate: { findFirst: lookup },
      roleplaySession: { findFirst: vi.fn().mockResolvedValue(null), create },
      roleplayAccess: { create: accessCreate },
    };
    mocks.transaction.mockImplementationOnce(async (callback) => callback(tx));
    const response = await POST(bulkRequest(1, 'all-candidates'));
    expect(response.status, await response.clone().text()).toBe(200);
    expect((await response.json()).data).toMatchObject({ bulk: true, createdCount: 2, skippedCount: 0, sessionIds: ['candidate-31', 'candidate-32'] });
    expect(mocks.upload).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledTimes(2);
    const first = create.mock.calls[0][0].data;
    const second = create.mock.calls[1][0].data;
    expect(first).toMatchObject({ recruitmentCandidateId: 31, interpreterId: null, status: 'DRAFT' });
    expect(second).toMatchObject({ recruitmentCandidateId: 32, interpreterId: null, status: 'DRAFT' });
    expect(first.baseAudioUrl).toBe(second.baseAudioUrl);
    expect(accessCreate).toHaveBeenCalledTimes(2);
    const a = accessCreate.mock.calls[0][0].data;
    const b = accessCreate.mock.calls[1][0].data;
    expect(a.sessionId).toBe('candidate-31');
    expect(b.sessionId).toBe('candidate-32');
    expect(a.inviteCode).toMatch(/^[A-F0-9]{24}$/);
    expect(a.inviteCode).not.toBe(b.inviteCode);
    expect(a.tokenHash).not.toBe(b.tokenHash);
  });
});
