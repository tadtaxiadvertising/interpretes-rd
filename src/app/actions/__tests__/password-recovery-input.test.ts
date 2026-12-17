// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ createClient: vi.fn(), reset: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: m.createClient, isSupabaseConfigError: () => false }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseServiceRoleKey: vi.fn() }));
vi.mock('@/lib/supabase/auth-users', () => ({ inviteCandidateAuthUser: vi.fn(), repairAuthUser: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ default: {} }));
vi.mock('@/lib/auth/current-actor', () => ({ getCurrentActor: vi.fn() }));
import { requestPasswordReset } from '../auth';

function form(email?: string) {
  const data = new FormData();
  if (email !== undefined) data.set('email', email);
  return data;
}
beforeEach(() => {
  vi.resetAllMocks();
  m.createClient.mockResolvedValue({ auth: { resetPasswordForEmail: m.reset } });
  m.reset.mockResolvedValue({ error: null });
});
describe('password recovery input boundary', () => {
  it.each([undefined, '', 'not-an-email', 'x'.repeat(255) + '@example.test'])('rejects invalid email before provider work', async (email) => {
    expect(await requestPasswordReset(form(email))).toEqual({ success: false, error: 'Introduce un correo electrónico válido.' });
    expect(m.createClient).not.toHaveBeenCalled();
  });
  it('rejects file input without throwing', async () => {
    const data = form();
    data.set('email', new Blob(['synthetic']), 'email.txt');
    expect(await requestPasswordReset(data)).toMatchObject({ success: false });
    expect(m.createClient).not.toHaveBeenCalled();
  });
  it('normalizes the address and keeps the existing recovery callback', async () => {
    expect(await requestPasswordReset(form(' PERSON@EXAMPLE.TEST '))).toEqual({ success: true });
    expect(m.reset).toHaveBeenCalledExactlyOnceWith('person@example.test', {
      redirectTo: expect.stringContaining('/auth/callback?next=/reset-password'),
    });
  });
  it('contains provider errors without revealing private diagnostics', async () => {
    m.reset.mockRejectedValueOnce(new Error('SYNTHETIC_PRIVATE_DETAIL'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await requestPasswordReset(form('person@example.test'));
      expect(result).toMatchObject({ success: false });
      expect(JSON.stringify(result)).not.toContain('SYNTHETIC_PRIVATE_DETAIL');
      expect(JSON.stringify(log.mock.calls)).not.toContain('SYNTHETIC_PRIVATE_DETAIL');
    } finally {
      log.mockRestore();
    }
  });
});
