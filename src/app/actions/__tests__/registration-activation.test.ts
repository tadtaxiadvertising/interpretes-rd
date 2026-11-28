// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  invite: vi.fn(), confirmed: vi.fn(), createClient: vi.fn(), serviceKey: vi.fn(),
  profile: vi.fn(), rbac: vi.fn(), candidate: vi.fn(), limit: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: m.createClient, isSupabaseConfigError: () => false }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseServiceRoleKey: m.serviceKey }));
vi.mock('@/lib/supabase/auth-users', () => ({
  inviteCandidateAuthUser: m.invite, upsertConfirmedAuthUser: m.confirmed, repairAuthUser: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({ default: {
  userProfile: { findUnique: m.profile },
  rbacUser: { findUnique: m.rbac },
  recruitmentCandidate: { findUnique: m.candidate },
}}));
vi.mock('@/lib/auth/current-actor', () => ({ getCurrentActor: vi.fn() }));
vi.mock('@/lib/security/rate-limit', () => ({ rateLimit: m.limit }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: vi.fn() }));
import { register } from '../auth';
import { PROTECTED_ADMIN_EMAILS } from '@/lib/admin-identity';

function form(email = 'candidate@example.test') {
  const f = new FormData();
  f.set('email', email);
  f.set('name', 'Test Candidate');
  f.set('password', 'UNTRUSTED_PASSWORD');
  f.set('role', 'admin');
  return f;
}
beforeEach(() => {
  vi.resetAllMocks();
  m.profile.mockResolvedValue(null);
  m.rbac.mockResolvedValue(null);
  m.candidate.mockResolvedValue({ applications: [{ status: 'APPLIED' }] });
  m.serviceKey.mockReturnValue('test-only');
  m.limit.mockReturnValue({ success: true });
  m.invite.mockResolvedValue({ user: { id: 'test-user' }, invited: true });
});
describe('public registration requires mailbox activation', () => {
  it('requests an invitation without passing client password or role', async () => {
    expect(await register(form())).toEqual({ success: true });
    expect(m.invite).toHaveBeenCalledExactlyOnceWith({
      email: 'candidate@example.test', displayName: 'Test Candidate', accountType: 'candidate',
      redirectTo: expect.stringContaining('/auth/callback?next=/reset-password'),
    });
    expect(m.createClient).not.toHaveBeenCalled();
    expect(m.confirmed).not.toHaveBeenCalled();
  });
  it.each(['profile', 'rbac'] as const)('does not modify existing %s accounts', async (kind) => {
    m[kind].mockResolvedValue({ id: 'existing' });
    expect(await register(form())).toEqual({ success: true });
    expect(m.invite).not.toHaveBeenCalled();
  });
  it('does not provision protected administrator identities', async () => {
    expect(await register(form(PROTECTED_ADMIN_EMAILS[0]))).toEqual({ success: true });
    expect(m.invite).not.toHaveBeenCalled();
  });
  it('fails closed without an admin configuration or available quota', async () => {
    m.serviceKey.mockReturnValueOnce(undefined);
    expect(await register(form())).toMatchObject({ success: false });
    m.limit.mockReturnValueOnce({ success: false });
    expect(await register(form())).toMatchObject({ success: false });
    expect(m.invite).not.toHaveBeenCalled();
  });
  it('does not create an authenticated session after a mail failure', async () => {
    m.invite.mockRejectedValueOnce(new Error('private provider detail'));
    expect(await register(form())).toMatchObject({ success: false });
    expect(m.createClient).not.toHaveBeenCalled();
    expect(m.confirmed).not.toHaveBeenCalled();
  });
});
