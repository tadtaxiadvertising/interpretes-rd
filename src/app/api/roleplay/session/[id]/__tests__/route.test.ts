import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  identity: null as any,
  session: null as any,
  findUnique: vi.fn(),
  openingQuery: vi.fn(),
  getSignedAudioUrl: vi.fn(),
  actorFromBearer: vi.fn(),
}));

vi.mock('@/lib/identity/resolve-user', () => ({
  resolveCurrentIdentity: async () => m.identity,
}));

vi.mock('@/lib/api-auth', () => ({ actorFromBearer: m.actorFromBearer }));

vi.mock('@/lib/prisma', () => ({
  default: { roleplaySession: { findUnique: m.findUnique }, $queryRaw: m.openingQuery },
}));

vi.mock('@/lib/security/rate-limit', () => ({
  applyRateLimit: () => ({ success: true }),
  createRateLimitHeaders: () => ({}),
  RATE_LIMITS: { sessionAccess: {} },
}));

vi.mock('@/lib/roleplay', () => ({ getSignedAudioUrl: m.getSignedAudioUrl }));

import { GET } from '@/app/api/roleplay/session/[id]/route';

function makeRequest(cookieSessionId?: string, authorization?: string) {
  return new NextRequest('http://localhost/api/roleplay/session/sess-1', {
    method: 'GET',
    headers: {
      ...(cookieSessionId ? { cookie: `roleplay_session=${cookieSessionId}` } : {}),
      ...(authorization !== undefined ? { Authorization: authorization } : {}),
    },
  });
}

const params = Promise.resolve({ id: 'sess-1' });

function candidateSession(status: string) {
  return {
    id: 'sess-1',
    status,
    interpreterId: null,
    recruitmentCandidateId: 5,
    baseAudioUrl: 'https://x/a.webm',
    recordedAudioUrl: null,
    currentScenarioIndex: 0,
    access: { tokenHash: 'h', usedAt: null, validatedAt: new Date() },
    scenarios: [],
  };
}

describe('GET /api/roleplay/session/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.identity = { userId: 'cookie-owner', role: 'candidate', interpreterId: null, candidateId: 5 };
    m.actorFromBearer.mockResolvedValue(null);
    m.session = candidateSession('STARTED');
    m.findUnique.mockImplementation(async () => m.session);
    m.getSignedAudioUrl.mockImplementation(async (path: string) => `https://signed.test/${path}`);
  });

  it.each([
    { reason: 'no scenarios', scenarios: [] },
    { reason: 'empty audio reference', scenarios: [{ id: 'empty', order: 0, title: 'Incomplete', baseAudioUrl: '', responses: [] }] },
  ])('rejects direct playback of an incomplete interpreter draft: $reason', async ({ scenarios }) => {
    m.identity = { userId: 'worker', role: 'interpreter', interpreterId: 7 };
    m.session = { ...candidateSession('DRAFT'), interpreterId: 7, recruitmentCandidateId: null, scenarios };
    const res = await GET(makeRequest(), { params });
    expect(res.status).toBe(409);
    expect(m.getSignedAudioUrl).not.toHaveBeenCalled();
  });

  it('preserves direct access for a completed historical interpreter draft', async () => {
    m.identity = { userId: 'worker', role: 'interpreter', interpreterId: 7 };
    m.session = {
      ...candidateSession('DRAFT'), interpreterId: 7, recruitmentCandidateId: null,
      scenarios: [{ id: 'ready', order: 0, title: 'Ready', baseAudioUrl: 'https://x/base.webm', responses: [] }],
    };
    const res = await GET(makeRequest(), { params });
    expect(res.status).toBe(200);
  });

  it('keeps cookie-only playback without requiring a Bearer token', async () => {
    const res = await GET(makeRequest('sess-1'), { params });
    expect(res.status).toBe(200);
    expect(m.actorFromBearer).not.toHaveBeenCalled();
  });

  it('rejects an invalid explicit Bearer even when the candidate cookie is valid', async () => {
    const res = await GET(makeRequest('sess-1', 'Bearer invalid-token'), { params });
    expect(res.status).toBe(401);
    expect(m.actorFromBearer).toHaveBeenCalledOnce();
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.getSignedAudioUrl).not.toHaveBeenCalled();
  });

  it('rejects a Bearer from another candidate before retrieving the session', async () => {
    m.actorFromBearer.mockResolvedValue({
      userId: 'other-person', role: 'candidate', candidateId: 5, interpreterId: null,
    });
    const res = await GET(makeRequest('sess-1', 'Bearer other-candidate'), { params });
    expect(res.status).toBe(403);
    expect(m.findUnique).not.toHaveBeenCalled();
  });

  it('rejects mismatched candidate ownership despite the same Bearer user and role', async () => {
    m.actorFromBearer.mockResolvedValue({
      userId: 'cookie-owner', role: 'candidate', candidateId: 99, interpreterId: null,
    });
    const res = await GET(makeRequest('sess-1', 'Bearer mismatched-candidate'), { params });
    expect(res.status).toBe(403);
    expect(m.findUnique).not.toHaveBeenCalled();
  });

  it('rejects an interpreter Bearer alongside an admin cookie before accessing evaluator keys', async () => {
    m.identity = { userId: 'admin-user', role: 'admin', interpreterId: null, candidateId: null };
    m.actorFromBearer.mockResolvedValue({
      userId: 'interpreter-user', role: 'interpreter', candidateId: null, interpreterId: 21,
    });
    const res = await GET(makeRequest(undefined, 'Bearer interpreter-token'), { params });
    expect(res.status).toBe(403);
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.getSignedAudioUrl).not.toHaveBeenCalled();
  });

  it('allows a verified Bearer matching the cookie owner and candidate ID', async () => {
    m.actorFromBearer.mockResolvedValue({
      userId: 'cookie-owner', role: 'candidate', candidateId: 5, interpreterId: null,
    });
    const res = await GET(makeRequest('sess-1', 'Bearer matching-token'), { params });
    expect(res.status).toBe(200);
    expect((await res.json()).data.id).toBe('sess-1');
  });

  it('rejects a candidate without the bound session cookie', async () => {
    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.success).toBe(false);
  });

  it('rejects a cookie bound to a different session', async () => {
    const res = await GET(makeRequest('sess-other'), { params });

    expect(res.status).toBe(403);
  });

  it('allows the bound candidate to read an active attempt', async () => {
    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.id).toBe('sess-1');
  });

  it('does not expose evaluator expected keys to a candidate', async () => {
    m.session = {
      ...candidateSession('STARTED'),
      scenarios: [{
        id: 'scenario-1',
        order: 0,
        title: 'Scenario 1',
        baseAudioUrl: 'https://x/base.webm',
        durationLimitSec: 120,
        scriptPrompt: 'Candidate-facing prompt',
        expectedKeys: ['CONFIDENTIAL QA ANSWER'],
        studioTurn: 17,
        studioSpeaker: 'speaker_2',
        studioLanguage: 'es',
        sourceStartSec: 123.45,
        sourceEndSec: 146.78,
        responses: [],
      }],
    };

    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.scenarios[0]).not.toHaveProperty('expectedKeys');
    expect(body.data.scenarios[0].interpretationDirection).toBe('es-en');
    for (const key of ['studioTurn', 'studioSpeaker', 'studioLanguage', 'sourceStartSec', 'sourceEndSec']) {
      expect(body.data.scenarios[0]).not.toHaveProperty(key);
    }
    expect(JSON.stringify(body)).not.toContain('CONFIDENTIAL QA ANSWER');
    expect(JSON.stringify(body)).not.toContain('speaker_2');
    expect(JSON.stringify(body)).not.toContain('123.45');
    expect(m.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({
        scenarios: expect.objectContaining({
          select: expect.objectContaining({
            studioTurn: false,
            studioSpeaker: false,
            studioLanguage: true,
            sourceStartSec: false,
            sourceEndSec: false,
          }),
        }),
      }),
    }));
  });

  it('only exposes a supported interpretation direction while base audio access is permitted', async () => {
    const session = candidateSession('STARTED');
    const scenario = {
      id: 'scenario-1', order: 0, title: 'Scenario 1',
      baseAudioUrl: 'https://x/base.webm', studioLanguage: 'en', responses: [],
    };
    m.session = { ...session, scenarios: [scenario, { ...scenario, id: 'scenario-2', order: 1, studioLanguage: 'unknown' }] };
    let body = await (await GET(makeRequest('sess-1'), { params })).json();
    expect(body.data.scenarios[0].interpretationDirection).toBe('en-es');
    expect(body.data.scenarios[1]).not.toHaveProperty('interpretationDirection');
    m.session.access = { ...session.access, validatedAt: null };
    body = await (await GET(makeRequest('sess-1'), { params })).json();
    expect(body.data.scenarios[0]).not.toHaveProperty('interpretationDirection');
    m.session.access = { ...session.access, usedAt: new Date() };
    body = await (await GET(makeRequest('sess-1'), { params })).json();
    expect(body.data.scenarios[0]).not.toHaveProperty('interpretationDirection');
  });

  it('does not expose internal Studio metadata to the interpreter owning a session', async () => {
    m.identity = { role: 'interpreter', interpreterId: 7, candidateId: null };
    m.session = {
      ...candidateSession('STARTED'),
      recruitmentCandidateId: null,
      interpreterId: 7,
      scenarios: [{
        id: 'scenario-1', order: 0, title: 'Scenario 1',
        baseAudioUrl: 'https://x/base.webm',
        durationLimitSec: 120, scriptPrompt: null,
        studioTurn: 17, studioSpeaker: 'speaker_2', studioLanguage: 'es',
        sourceStartSec: 123.45, sourceEndSec: 146.78,
        expectedKeys: ['ADMIN QA KEY'],
        responses: [],
      }],
    };
    const res = await GET(makeRequest(), { params });
    const body = await res.json();
    expect(res.status).toBe(200);
    for (const key of ['expectedKeys', 'studioTurn', 'studioSpeaker', 'studioLanguage', 'sourceStartSec', 'sourceEndSec']) {
      expect(body.data.scenarios[0]).not.toHaveProperty(key);
    }
    expect(body.data.scenarios[0].title).toBe('Scenario 1');
    expect(body.data.scenarios[0].interpretationDirection).toBe('es-en');
  });

  afterEach(() => vi.unstubAllEnvs());

  it('withholds clinical audio and prompts until required opening evidence exists', async () => {
    vi.stubEnv('ROLEPLAY_BILINGUAL_OPENING_API_ENABLED', 'true');
    m.session = { ...candidateSession('STARTED'), baseAudioPath: 'base/sess-1/original.webm',
      scenarios: [{ id: 'first', order: 0, title: 'Consultation', baseAudioUrl: 'https://x/clinical.webm',
        scriptPrompt: 'Clinical prompt', studioLanguage: 'en', responses: [] }] };
    m.openingQuery.mockResolvedValueOnce([{ required: true }]);
    const locked = await (await GET(makeRequest('sess-1'), { params })).json();
    expect(locked.data.openingPlaybackLocked).toBe(true);
    expect(locked.data.baseAudioUrl).toBeNull();
    expect(locked.data.scenarios[0]).toMatchObject({ baseAudioUrl: '', scriptPrompt: null });
    expect(locked.data.scenarios[0]).not.toHaveProperty('interpretationDirection');
    expect(m.getSignedAudioUrl).not.toHaveBeenCalled();
    m.openingQuery.mockResolvedValueOnce([{ required: true,
      sourceAudioPath: 'openings/sess-1/123e4567-e89b-42d3-a456-426614174000.webm',
      durationSec: 42, confirmedAt: new Date() }]);
    const unlocked = await (await GET(makeRequest('sess-1'), { params })).json();
    expect(unlocked.data).not.toHaveProperty('openingPlaybackLocked');
    expect(unlocked.data.baseAudioUrl).toBe('https://signed.test/base/sess-1/original.webm');
    expect(unlocked.data.scenarios[0]).toMatchObject({ baseAudioUrl: 'https://x/clinical.webm', scriptPrompt: 'Clinical prompt', interpretationDirection: 'en-es' });
  });

  it('signs canonical base audio when a session has no legacy URL', async () => {
    m.session = {
      ...candidateSession('STARTED'),
      baseAudioUrl: null,
      baseAudioPath: 'base/sess-1/original.webm',
    };
    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.baseAudioUrl).toBe('https://signed.test/base/sess-1/original.webm');
    expect(m.getSignedAudioUrl).toHaveBeenCalledWith('base/sess-1/original.webm', 3600);
  });

  it('never signs path-only base audio for an unvalidated or consumed invitation', async () => {
    m.session = {
      ...candidateSession('STARTED'),
      baseAudioUrl: null,
      baseAudioPath: 'base/sess-1/original.webm',
      access: { validatedAt: null, usedAt: null },
    };
    const invalid = await GET(makeRequest('sess-1'), { params });
    expect(invalid.status).toBe(200);
    expect((await invalid.json()).data.baseAudioUrl).toBeNull();
    expect(m.getSignedAudioUrl).not.toHaveBeenCalled();

    m.session.access = { validatedAt: new Date(), usedAt: new Date() };
    const consumed = await GET(makeRequest('sess-1'), { params });
    expect(consumed.status).toBe(200);
    expect((await consumed.json()).data.baseAudioUrl).toBeNull();
    expect(m.getSignedAudioUrl).not.toHaveBeenCalled();
  });

  it('signs path-only base audio for its assigned interpreter', async () => {
    m.identity = { userId: 'interpreter-user', role: 'interpreter', interpreterId: 7, candidateId: null };
    m.session = {
      ...candidateSession('STARTED'),
      interpreterId: 7,
      recruitmentCandidateId: null,
      baseAudioUrl: null,
      baseAudioPath: 'base/interpreter-7/recording.mp3',
    };
    const res = await GET(makeRequest(), { params });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.baseAudioUrl).toBe('https://signed.test/base/interpreter-7/recording.mp3');
  });

  it('refuses malformed path-only base audio and never sends its key to Storage', async () => {
    m.session = {
      ...candidateSession('STARTED'),
      baseAudioUrl: null,
      baseAudioPath: 'base/../private/recording.mp3',
    };
    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.baseAudioUrl).toBeNull();
    expect(m.getSignedAudioUrl).not.toHaveBeenCalled();
  });

  it('refreshes base audio playback URLs from the canonical Storage path', async () => {
    m.session = {
      ...candidateSession('STARTED'),
      baseAudioUrl: 'https://expired.example/base.webm',
      baseAudioPath: 'base/sess-1.webm',
    };

    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(m.getSignedAudioUrl).toHaveBeenCalledWith('base/sess-1.webm', 60 * 60);
    expect(body.data.baseAudioUrl).toBe('https://signed.test/base/sess-1.webm');
  });

  it('refreshes playback URLs from canonical paths and prefers the processed MP3', async () => {
    m.session = {
      ...candidateSession('STARTED'),
      scenarios: [{
        id: 'scenario-1',
        order: 0,
        title: 'Scenario 1',
        baseAudioUrl: 'https://x/base.webm',
        durationLimitSec: 120,
        scriptPrompt: null,
        expectedKeys: [],
        responses: [{
          sourceAudioUrl: 'https://expired.example/old.webm',
          sourceAudioPath: 'responses/sess-1/scenario-1/source.webm',
          processedAudioPath: 'responses/sess-1/scenario-1/source.mp3',
          durationSec: 40,
          selfScore: null,
          selfNotes: null,
        }],
      }],
    };

    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(m.getSignedAudioUrl).toHaveBeenCalledWith(
      'responses/sess-1/scenario-1/source.mp3',
      60 * 60,
    );
    expect(body.data.scenarios[0].responses[0].sourceAudioUrl)
      .toBe('https://signed.test/responses/sess-1/scenario-1/source.mp3');
    expect(body.data.scenarios[0].responses[0]).not.toHaveProperty('sourceAudioPath');
    expect(body.data.scenarios[0].responses[0]).not.toHaveProperty('processedAudioPath');
  });

  it.each(['responses/other/scenario-1/a.mp3','responses/sess-1/other/a.mp3',
    'private-base/bulk-123e4567-e89b-12d3-0456-426614174000/0.wav',
    'base/sess-1/a.mp3','responses/sess-1/../a.mp3','responses/sess-1/a%2fb.mp3',
    'responses/sess-1/a.mp3?token=SECRET','responses/sess-1/a.mp3\n'])(
    'does not sign or return stale URLs for an invalid persisted response key: %s',async(path)=>{
      m.session={...candidateSession('STARTED'),scenarios:[{
        id:'scenario-1',order:0,title:'Fixture',baseAudioUrl:'',durationLimitSec:120,scriptPrompt:null,
        responses:[{sourceAudioPath:path,processedAudioPath:null,sourceAudioUrl:'https://expired.example/old?token=SECRET',durationSec:30,selfScore:null,selfNotes:null}],
      }]};
      const res=await GET(makeRequest('sess-1'),{params});
      const body=await res.json();
      expect(res.status).toBe(200);
      expect(body.data.scenarios[0].responses[0].sourceAudioUrl).toBeNull();
      expect(JSON.stringify(body)).not.toContain('SECRET');
      expect(m.getSignedAudioUrl).not.toHaveBeenCalled();
    });

  it('ignores a foreign processed path and signs only the scoped original',async()=>{
    m.session={...candidateSession('STARTED'),scenarios:[{
      id:'scenario-1',order:0,title:'Fixture',baseAudioUrl:'',durationLimitSec:120,scriptPrompt:null,
      responses:[{sourceAudioPath:'responses/sess-1/scenario-1/source.webm',processedAudioPath:'responses/other/scenario-1/output.mp3',
        sourceAudioUrl:'https://expired.example/old',durationSec:30,selfScore:null,selfNotes:null}],
    }]};
    const res=await GET(makeRequest('sess-1'),{params});
    expect(res.status).toBe(200);
    expect((await res.json()).data.scenarios[0].responses[0].sourceAudioUrl).toBe('https://signed.test/responses/sess-1/scenario-1/source.webm');
    expect(m.getSignedAudioUrl).toHaveBeenCalledExactlyOnceWith('responses/sess-1/scenario-1/source.webm',3600);
  });

  it('recovers playback from the original when processed MP3 signing fails', async () => {
    m.session = {
      ...candidateSession('STARTED'),
      scenarios: [{
        id: 'scenario-1', order: 0, title: 'Clinical case',
        baseAudioUrl: '', durationLimitSec: 120, scriptPrompt: null,
        responses: [{
          sourceAudioPath: 'responses/sess-1/original.webm',
          processedAudioPath: 'responses/sess-1/converted.mp3',
          sourceAudioUrl: 'https://expired.example/old',
          durationSec: 30, selfScore: null, selfNotes: null,
        }],
      }],
    };
    m.getSignedAudioUrl.mockImplementation(async (path: string) => {
      if (path.endsWith('.mp3')) throw new Error('converted output missing');
      return 'https://signed.test/source.webm';
    });
    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.scenarios[0].responses[0].sourceAudioUrl)
      .toBe('https://signed.test/source.webm');
    expect(m.getSignedAudioUrl.mock.calls.map((args: unknown[]) => args[0])).toEqual([
      'responses/sess-1/converted.mp3',
      'responses/sess-1/original.webm',
    ]);
    expect(body.data.scenarios[0].responses[0]).not.toHaveProperty('sourceAudioPath');
    expect(body.data.scenarios[0].responses[0]).not.toHaveProperty('processedAudioPath');
  });

  it('does not return the original persisted URL when both audio signatures fail', async () => {
    m.session = {
      ...candidateSession('STARTED'),
      scenarios: [{
        id: 'scenario-1', order: 0, title: 'Clinical case',
        baseAudioUrl: '', durationLimitSec: 120, scriptPrompt: null,
        responses: [{
          sourceAudioPath: 'responses/sess-1/original.webm',
          processedAudioPath: 'responses/sess-1/converted.mp3',
          sourceAudioUrl: 'https://expired.example/old',
          durationSec: 30, selfScore: null, selfNotes: null,
        }],
      }],
    };
    m.getSignedAudioUrl.mockRejectedValue(new Error('private provider detail'));
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await GET(makeRequest('sess-1'), { params });
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.data.scenarios[0].responses[0].sourceAudioUrl).toBeNull();
      expect(m.getSignedAudioUrl).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(body)).not.toContain('expired.example');
      expect(JSON.stringify(logs.mock.calls)).not.toContain('private provider detail');
    } finally {
      logs.mockRestore();
    }
  });

  it('redacts legacy and signed response audio for an unvalidated candidate invitation', async () => {
    const original = candidateSession('SUBMITTED');
    m.session = {
      ...original,
      baseAudioUrl: 'https://private.example/base.mp3',
      baseAudioPath: 'base/sess-1.mp3',
      recordedAudioUrl: 'https://private.example/legacy-recording.webm',
      access: { ...original.access, validatedAt: null, usedAt: null },
      scenarios: [{
        id: 'scenario-1',
        order: 0,
        title: 'Clinical scenario',
        baseAudioUrl: 'https://private.example/clip.mp3',
        durationLimitSec: 120,
        scriptPrompt: null,
        expectedKeys: ['ADMIN ONLY'],
        responses: [{
          sourceAudioUrl: 'https://private.example/legacy-answer.webm',
          sourceAudioPath: 'responses/sess-1/answer.webm',
          processedAudioPath: 'responses/sess-1/answer.mp3',
          durationSec: 20,
          selfScore: null,
          selfNotes: null,
        }, {
          sourceAudioUrl: 'https://private.example/legacy-only.webm',
          sourceAudioPath: null,
          processedAudioPath: null,
          durationSec: 10,
          selfScore: null,
          selfNotes: null,
        }],
      }],
    };

    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.baseAudioUrl).toBeNull();
    expect(body.data.recordedAudioUrl).toBeNull();
    expect(body.data.canCompleteSelfAssessment).toBe(false);
    expect(body.data.scenarios[0].baseAudioUrl).toBe('');
    expect(body.data.scenarios[0].responses.map((r: { sourceAudioUrl: string | null }) => r.sourceAudioUrl))
      .toEqual([null, null]);
    expect(body.data.scenarios[0].responses[0]).not.toHaveProperty('sourceAudioPath');
    expect(body.data.scenarios[0].responses[0]).not.toHaveProperty('processedAudioPath');
    expect(JSON.stringify(body)).not.toContain('private.example');
    expect(JSON.stringify(body)).not.toContain('ADMIN ONLY');
    expect(m.getSignedAudioUrl).not.toHaveBeenCalled();
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('lets a submitted candidate review their own recording after invite consumption', async () => {
    const original = candidateSession('SUBMITTED');
    m.session = {
      ...original,
      baseAudioPath: 'base/sess-1.mp3',
      recordedAudioUrl: 'https://private.example/legacy-recording.webm',
      access: { ...original.access, usedAt: new Date() },
      scenarios: [{
        id: 'scenario-1',
        order: 0,
        title: 'Clinical scenario',
        baseAudioUrl: 'https://private.example/clip.mp3',
        durationLimitSec: 120,
        scriptPrompt: null,
        expectedKeys: [],
        responses: [{
          sourceAudioUrl: 'https://private.example/old.webm',
          sourceAudioPath: 'responses/sess-1/answer.webm',
          processedAudioPath: 'responses/sess-1/answer.mp3',
          durationSec: 20,
          selfScore: null,
          selfNotes: null,
        }],
      }],
    };
    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.status).toBe('SUBMITTED');
    expect(body.data.baseAudioUrl).toBeNull();
    expect(body.data.recordedAudioUrl).toBeNull();
    expect(body.data.scenarios[0].baseAudioUrl).toBe('');
    expect(body.data.canCompleteSelfAssessment).toBe(true);
    expect(m.getSignedAudioUrl).toHaveBeenCalledWith('responses/sess-1/answer.mp3', 3600);
    expect(m.getSignedAudioUrl).not.toHaveBeenCalledWith('base/sess-1.mp3', 3600);
    expect(body.data.scenarios[0].responses[0].sourceAudioUrl)
      .toBe('https://signed.test/responses/sess-1/answer.mp3');
  });

  it('preserves administrator playback access even when a candidate invitation is consumed', async () => {
    m.identity = { role: 'admin', interpreterId: null, candidateId: null };
    m.session = {
      ...candidateSession('SUBMITTED'),
      access: { tokenHash: 'h', validatedAt: new Date(), usedAt: new Date() },
      scenarios: [{
        id: 'scenario-1',
        order: 0,
        title: 'Scenario',
        baseAudioUrl: 'https://private.example/clip.mp3',
        durationLimitSec: 120,
        scriptPrompt: null,
        expectedKeys: [],
        responses: [{
          sourceAudioUrl: 'https://private.example/old.webm',
          sourceAudioPath: 'responses/sess-1/source.webm',
          processedAudioPath: null,
          durationSec: 25,
          selfScore: null,
          selfNotes: null,
        }],
      }],
    };
    const res = await GET(makeRequest(), { params });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(m.getSignedAudioUrl).toHaveBeenCalledWith('responses/sess-1/source.webm', 3600);
    expect(body.data.scenarios[0].responses[0].sourceAudioUrl)
      .toBe('https://signed.test/responses/sess-1/source.webm');
  });

  it('keeps evaluator expected keys available to administrators', async () => {
    m.identity = { role: 'admin', interpreterId: null, candidateId: null };
    m.session = {
      ...candidateSession('STARTED'),
      scenarios: [{
        id: 'scenario-1',
        order: 0,
        title: 'Scenario 1',
        baseAudioUrl: 'https://x/base.webm',
        durationLimitSec: 120,
        scriptPrompt: 'Candidate-facing prompt',
        expectedKeys: ['ADMIN QA KEY'],
        studioTurn: 17,
        studioSpeaker: 'speaker_2',
        studioLanguage: 'es',
        sourceStartSec: 123.45,
        sourceEndSec: 146.78,
        responses: [],
      }],
    };

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.scenarios[0].expectedKeys).toEqual(['ADMIN QA KEY']);
    expect(body.data.scenarios[0]).toMatchObject({
      studioTurn: 17,
      studioSpeaker: 'speaker_2',
      studioLanguage: 'es',
      sourceStartSec: 123.45,
      sourceEndSec: 146.78,
    });
    expect(m.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({
        scenarios: expect.objectContaining({
          select: expect.objectContaining({
            studioTurn: true,
            studioSpeaker: true,
            studioLanguage: true,
            sourceStartSec: true,
            sourceEndSec: true,
          }),
        }),
      }),
    }));
  });

  it('lets the bound candidate reload a submitted attempt (read-only)', async () => {
    m.session = candidateSession('SUBMITTED');

    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.status).toBe('SUBMITTED');
  });

  it('offers recovery only for a submitted attempt with missing self-assessment', async () => {
    m.session = {
      ...candidateSession('SUBMITTED'),
      scenarios: [{
        id: 'scenario-1',
        order: 0,
        title: 'Scenario 1',
        baseAudioUrl: 'https://x/base.webm',
        durationLimitSec: 120,
        scriptPrompt: null,
        expectedKeys: [],
        responses: [{ sourceAudioUrl: 'https://x/response.webm', durationSec: 40, selfScore: { fluency: 8 }, selfNotes: null }],
      }],
    };

    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.canCompleteSelfAssessment).toBe(true);
    expect(body.data.scenarios[0]).not.toHaveProperty('expectedKeys');
  });

  it('offers submitted-candidate recovery when only the canonical response Storage path remains', async () => {
    m.session = {
      ...candidateSession('SUBMITTED'),
      scenarios: [{
        id: 'scenario-1',
        order: 0,
        title: 'Scenario',
        baseAudioUrl: 'https://x/base.webm',
        durationLimitSec: 120,
        scriptPrompt: null,
        expectedKeys: [],
        responses: [{
          sourceAudioUrl: null,
          sourceAudioPath: 'responses/sess-1/scenario-1/source.webm',
          processedAudioPath: null,
          durationSec: 25,
          selfScore: { fluency: 7 },
          selfNotes: null,
        }],
      }],
    };
    const res = await GET(makeRequest('sess-1'), { params });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.canCompleteSelfAssessment).toBe(true);
    expect(m.getSignedAudioUrl).toHaveBeenCalledWith('responses/sess-1/scenario-1/source.webm', 3600);
    expect(body.data.scenarios[0].responses[0].sourceAudioUrl)
      .toBe('https://signed.test/responses/sess-1/scenario-1/source.webm');
    expect(body.data.scenarios[0].responses[0]).not.toHaveProperty('sourceAudioPath');
  });

  it('rejects an interpreter who does not own the session', async () => {
    m.session = { ...candidateSession('STARTED'), recruitmentCandidateId: null, interpreterId: 7 };
    m.identity = { role: 'interpreter', interpreterId: 999 };

    const res = await GET(makeRequest(), { params });

    expect(res.status).toBe(403);
  });

  it('does not let a legacy interpreterId override candidate ownership', async () => {
    m.session = { ...candidateSession('STARTED'), interpreterId: 7 };
    m.identity = { role: 'interpreter', interpreterId: 7, candidateId: null };

    const res = await GET(makeRequest('sess-1'), { params });

    expect(res.status).toBe(403);
  });

  it('allows the candidate owner to read a dual-linked legacy session', async () => {
    m.session = { ...candidateSession('STARTED'), interpreterId: 7 };

    const res = await GET(makeRequest('sess-1'), { params });

    expect(res.status).toBe(200);
  });

  it('does not log or return private URLs when Storage signature refresh fails', async () => {
    const secret = 'https://internal-storage.invalid/audio?token=secret-storage-token';
    m.session = {
      ...candidateSession('STARTED'),
      baseAudioPath: 'base/sess-1.webm',
      scenarios: [{
        id: 'scenario-1',
        order: 0,
        title: 'Scenario',
        baseAudioUrl: 'https://legacy.example/clip.webm',
        durationLimitSec: 120,
        scriptPrompt: null,
        expectedKeys: [],
        responses: [{
          sourceAudioUrl: 'https://old.example/audio.webm',
          sourceAudioPath: 'responses/sess-1/audio.webm',
          processedAudioPath: null,
          durationSec: 25,
          selfScore: null,
          selfNotes: null,
        }],
      }],
    };
    m.getSignedAudioUrl.mockRejectedValue(new Error(secret));
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await GET(makeRequest('sess-1'), { params });
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.data.baseAudioUrl).toBeNull();
      expect(body.data.scenarios[0].responses[0].sourceAudioUrl).toBeNull();
      expect(JSON.stringify(body)).not.toContain('secret-storage-token');
      expect(JSON.stringify(logs.mock.calls)).not.toContain('secret-storage-token');
      expect(JSON.stringify(logs.mock.calls)).not.toContain('internal-storage.invalid');
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    } finally {
      logs.mockRestore();
    }
  });

  it('never exposes internal database errors in participant API responses', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      m.findUnique.mockRejectedValueOnce(
        new Error('postgresql://private-admin:secret@private-db.example/roleplay'),
      );

      const res = await GET(makeRequest('sess-1'), { params });
      const body = await res.json();

      expect(res.status).toBe(500);
      expect(body.success).toBe(false);
      expect(body.error).toBe('No fue posible cargar la sesión. Inténtalo nuevamente.');
      expect(JSON.stringify(body)).not.toContain('secret');
      expect(JSON.stringify(body)).not.toContain('private-db.example');
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-db.example');
      expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    } finally {
      log.mockRestore();
    }
  });

  it('never logs an injected exception name containing a credential', async () => {
    const injected = new Error('Internal error');
    injected.name = 'Bearer PRIVATE_DB_TOKEN';
    m.findUnique.mockRejectedValueOnce(injected);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await GET(makeRequest('sess-1'), { params });
      expect(res.status).toBe(500);
      expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_DB_TOKEN');
      expect(log).toHaveBeenCalledWith('Get Session Error:', 'Error');
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(res.headers.get('Vary')).toBe('Cookie, Authorization');
    } finally {
      log.mockRestore();
    }
  });

  it('never caches private rejection responses', async () => {
    m.identity = null;
    const unauthorized = await GET(makeRequest('sess-1'), { params });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get('Cache-Control')).toBe('private, no-store');
    expect(unauthorized.headers.get('Vary')).toBe('Cookie, Authorization');

    m.identity = { role: 'candidate', candidateId: 99, interpreterId: null };
    const denied = await GET(makeRequest('sess-1'), { params });
    expect(denied.status).toBe(403);
    expect(denied.headers.get('Cache-Control')).toBe('private, no-store');
    expect(denied.headers.get('Vary')).toBe('Cookie, Authorization');
  });

  it('marks authorized session responses private and uncacheable', async () => {
    const res = await GET(makeRequest('sess-1'), { params });

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Vary')).toBe('Cookie, Authorization');
  });

  it('returns 401 to an anonymous user before accessing a private session', async () => {
    m.identity = null;
    const res = await GET(makeRequest('sess-1'), { params });

    expect(res.status).toBe(401);
    expect(m.findUnique).not.toHaveBeenCalled();
  });

  it('allows the owning interpreter to read an interpreter-only roleplay without a candidate cookie', async () => {
    m.session = {
      ...candidateSession('IN_PROGRESS'),
      recruitmentCandidateId: null,
      interpreterId: 21,
      scenarios: [{
        id: 'scenario-1',
        order: 0,
        title: 'English to Spanish',
        baseAudioUrl: 'https://example.test/base.mp3',
        durationLimitSec: 120,
        scriptPrompt: 'Interpret accurately',
        expectedKeys: ['EVALUATOR PRIVATE ANSWER'],
        responses: [],
      }],
    };
    m.identity = { role: 'interpreter', interpreterId: 21, candidateId: null };

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.scenarios).toHaveLength(1);
    expect(body.data.scenarios[0]).not.toHaveProperty('expectedKeys');
    expect(JSON.stringify(body)).not.toContain('EVALUATOR PRIVATE ANSWER');
  });

  it('denies a different candidate even when they have the correct session cookie', async () => {
    m.identity = { role: 'candidate', candidateId: 99, interpreterId: null };
    const res = await GET(makeRequest('sess-1'), { params });

    expect(res.status).toBe(403);
  });

  it('denies candidates access to interpreter-only sessions', async () => {
    m.session = { ...candidateSession('IN_PROGRESS'), recruitmentCandidateId: null, interpreterId: 5 };
    m.identity = { role: 'candidate', candidateId: 5, interpreterId: null };
    const res = await GET(makeRequest('sess-1'), { params });

    expect(res.status).toBe(403);
  });

  it.each(['CANCELLED', 'EXPIRED'])(
    'denies an interpreter access to their own %s attempt',
    async (status) => {
      m.session = {
        ...candidateSession(status),
        recruitmentCandidateId: null,
        interpreterId: 21,
      };
      m.identity = { role: 'interpreter', interpreterId: 21, candidateId: null };
      const res = await GET(makeRequest(), { params });
      expect(res.status).toBe(403);
      expect(m.getSignedAudioUrl).not.toHaveBeenCalled();
    },
  );

  it('retains administrator read access to a cancelled interpreter attempt for audit', async () => {
    m.session = {
      ...candidateSession('CANCELLED'),
      recruitmentCandidateId: null,
      interpreterId: 21,
    };
    m.identity = { role: 'admin', interpreterId: null, candidateId: null };
    const res = await GET(makeRequest(), { params });
    expect(res.status).toBe(200);
    expect((await res.json()).data.status).toBe('CANCELLED');
  });

  it('denies candidates access to a cancelled attempt even if they own its cookie', async () => {
    m.session = candidateSession('CANCELLED');
    const res = await GET(makeRequest('sess-1'), { params });

    expect(res.status).toBe(403);
  });

});
