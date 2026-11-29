import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { getRoleplaySnapshotHash } from '@/lib/roleplay-library';
import { POST } from './route';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), bearer: vi.fn(), source: vi.fn(), archive: vi.fn(), sign: vi.fn() }));
vi.mock('@/lib/auth/actions', () => ({ validateAction: mocks.auth }));
vi.mock('@/lib/api-auth', () => ({ actorFromBearer: mocks.bearer }));
vi.mock('@/lib/prisma', () => ({ default: { roleplaySession: { findUnique: mocks.source }, roleplayLibraryArchive: { findUnique: mocks.archive } } }));
vi.mock('@/lib/roleplay', () => ({ getAdminReviewUrl: mocks.sign }));

const scenarios = [
  { order: 1, title: 'First', baseAudioUrl: 'https://storage.invalid/storage/v1/object/public/roleplay-audio/base/first.mp3', durationLimitSec: 30, scriptPrompt: null },
  { order: 2, title: 'Second', baseAudioUrl: 'https://storage.invalid/storage/v1/object/public/roleplay-audio/base/second.mp3', durationLimitSec: 30, scriptPrompt: null },
];
const body = { sourceSessionId: 'session-123', fingerprint: getRoleplaySnapshotHash(scenarios), index: 1 };
const request = (payload: unknown = body, headers: Record<string,string> = {}) => new NextRequest('https://example.test/api/admin/roleplays/library/preview', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload),
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://storage.invalid');
  mocks.auth.mockResolvedValue({ user: { userId: 'admin' } });
  mocks.source.mockResolvedValue({ status: 'INVITED', scenarios });
  mocks.archive.mockResolvedValue(null);
  mocks.sign.mockResolvedValue('https://storage.invalid/signed?token=fixture');
});
afterEach(() => vi.unstubAllEnvs());

describe('library preview renewal', () => {
  it('signs only the selected reference in the verified snapshot', async () => {
    const response = await POST(request({ ...body, path: 'untrusted.mp3' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(mocks.sign).toHaveBeenCalledExactlyOnceWith('base/second.mp3');
    expect(await response.json()).toEqual({ success: true, data: { audioUrl: 'https://storage.invalid/signed?token=fixture' } });
  });
  it('rejects unauthorized callers and mismatched bearer before database access', async () => {
    mocks.auth.mockResolvedValueOnce({ error: 'Denied' });
    expect((await POST(request())).status).toBe(403);
    mocks.bearer.mockResolvedValueOnce({ role: 'admin', userId: 'different' });
    expect((await POST(request(body, { Authorization: 'Bearer fixture' }))).status).toBe(403);
    expect(mocks.source).not.toHaveBeenCalled();
  });
  it('rejects invalid index, stale fingerprint, archived, cancelled and external snapshots', async () => {
    expect((await POST(request({ ...body, index: -1 }))).status).toBe(400);
    expect((await POST(request({ ...body, fingerprint: 'a'.repeat(64) }))).status).toBe(409);
    mocks.archive.mockResolvedValueOnce({ archivedAt: new Date() });
    expect((await POST(request())).status).toBe(409);
    mocks.source.mockResolvedValueOnce({ status: 'CANCELLED', scenarios });
    expect((await POST(request())).status).toBe(409);
    mocks.source.mockResolvedValueOnce({ status: 'INVITED', scenarios: [{...scenarios[0], baseAudioUrl: 'https://external.invalid/audio.mp3'}] });
    expect((await POST(request())).status).toBe(409);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it('does not expose storage error details', async () => {
    mocks.sign.mockRejectedValueOnce(new Error('private-path?token=secret-fixture'));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('secret-fixture');
  });
});
