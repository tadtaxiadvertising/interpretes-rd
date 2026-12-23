// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  candidate: vi.fn(), createClient: vi.fn(), signIn: vi.fn(),
  profile: vi.fn(), profileUpdate: vi.fn(), profileUpsert: vi.fn(),
  rbac: vi.fn(), cookies: vi.fn(), setCookie: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: m.createClient, isSupabaseConfigError: () => false }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseServiceRoleKey: vi.fn() }));
vi.mock('@/lib/supabase/auth-users', () => ({ inviteCandidateAuthUser: vi.fn(), repairAuthUser: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ default: {
  recruitmentCandidate: { findUnique: m.candidate },
  userProfile: { findUnique: m.profile, update: m.profileUpdate, upsert: m.profileUpsert },
  rbacUser: { findUnique: m.rbac },
}}));
vi.mock('@/lib/auth/current-actor', () => ({ getCurrentActor: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: m.cookies, headers: vi.fn() }));
import { login } from '../auth';

function form(email = 'person@example.test', password = 'SyntheticPassword123', role = 'interpreter') {
  const data = new FormData();
  data.set('email', email);
  data.set('password', password);
  data.set('role', role);
  return data;
}
beforeEach(() => {
  vi.resetAllMocks();
  m.candidate.mockResolvedValue(null);
  m.createClient.mockResolvedValue({ auth: { signInWithPassword: m.signIn } });
  m.signIn.mockResolvedValue({ data: { user: { id: 'synthetic-id' } }, error: null });
  m.profile.mockResolvedValue({ role: 'interpreter' });
  m.cookies.mockResolvedValue({ set: m.setCookie });
});

describe('login validation boundary', () => {
  it.each([
    ['invalid-email', 'SyntheticPassword123', 'interpreter'],
    ['person@example.test', 'short', 'interpreter'],
    ['person@example.test', 'SyntheticPassword123', 'unknown'],
  ])('rejects invalid fields before database or provider work', async (email, password, role) => {
    expect(await login(form(email, password, role))).toMatchObject({ success: false });
    expect(m.candidate).not.toHaveBeenCalled();
    expect(m.createClient).not.toHaveBeenCalled();
    expect(m.cookies).not.toHaveBeenCalled();
  });

  it('rejects non-text form fields without throwing or querying the database', async () => {
    const data = form();
    data.set('email', new Blob(['synthetic']), 'email.txt');
    expect(await login(data)).toMatchObject({ success: false });
    expect(m.candidate).not.toHaveBeenCalled();
    expect(m.createClient).not.toHaveBeenCalled();
  });

  it('contains and redacts a recruitment database failure before authenticating', async () => {
    m.candidate.mockRejectedValueOnce(new Error('SYNTHETIC_PRIVATE_DB_DETAIL'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await login(form())).toEqual({ success: false, error: 'Error interno del sistema.' });
      expect(m.createClient).not.toHaveBeenCalled();
      expect(m.cookies).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toContain('SYNTHETIC_PRIVATE_DB_DETAIL');
    } finally {
      log.mockRestore();
    }
  });

  it('normalizes email and preserves interpreter access without portal elevation', async () => {
    expect(await login(form(' PERSON@EXAMPLE.TEST ', 'SyntheticPassword123', 'admin')))
      .toEqual({ success: true, role: 'interpreter' });
    expect(m.candidate).toHaveBeenCalledWith(expect.objectContaining({ where: { email: 'person@example.test' } }));
    expect(m.signIn).toHaveBeenCalledWith({ email: 'person@example.test', password: 'SyntheticPassword123' });
    expect(m.setCookie).toHaveBeenCalledWith('user-role', 'interpreter', expect.any(Object));
  });

  it('preserves candidate routing for an active application', async () => {
    m.candidate.mockResolvedValue({ applications: [{ status: 'APPLIED' }] });
    m.profile.mockResolvedValue({ role: 'candidate' });
    expect(await login(form())).toEqual({ success: true, role: 'candidate' });
    expect(m.setCookie).toHaveBeenCalledWith('user-role', 'candidate', expect.any(Object));
  });
});
