// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({
  createClient: vi.fn(), getUser: vi.fn(), updateUser: vi.fn(),
  localFind: vi.fn(), localUpdate: vi.fn(), hash: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: m.createClient, isSupabaseConfigError: () => false }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseServiceRoleKey: vi.fn() }));
vi.mock('@/lib/supabase/auth-users', () => ({ inviteCandidateAuthUser: vi.fn(), repairAuthUser: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ default: { rbacUser: { findUnique: m.localFind, updateMany: m.localUpdate } } }));
vi.mock('@/lib/auth/current-actor', () => ({ getCurrentActor: vi.fn() }));
vi.mock('bcryptjs', () => ({ default: { hash: m.hash } }));
import { updatePassword } from '../auth';

const user = { id: 'test-user', email: 'candidate@example.test', email_confirmed_at: '2020-01-01T00:00:00Z' };
function form(password = 'TestPassword123!', confirmation = password) {
  const data = new FormData();
  data.set('password', password);
  data.set('confirmPassword', confirmation);
  return data;
}
beforeEach(() => {
  vi.resetAllMocks();
  m.createClient.mockResolvedValue({ auth: { getUser: m.getUser, updateUser: m.updateUser } });
  m.getUser.mockResolvedValue({ data: { user }, error: null });
  m.updateUser.mockResolvedValue({ data: { user }, error: null });
  m.localFind.mockResolvedValue(null);
  m.localUpdate.mockResolvedValue({ count: 1 });
  m.hash.mockResolvedValue('test-hash');
});
describe('verified password activation', () => {
  it.each([null, { ...user, email_confirmed_at: undefined }, { ...user, is_anonymous: true }])('rejects a missing or unverified identity', async (actor) => {
    m.getUser.mockResolvedValue({ data: { user: actor }, error: null });
    expect(await updatePassword(form())).toMatchObject({ success: false });
    expect(m.updateUser).not.toHaveBeenCalled();
    expect(m.localFind).not.toHaveBeenCalled();
  });
  it('rejects a short or oversized password before calling the provider', async () => {
    expect(await updatePassword(form('short'))).toMatchObject({ success: false });
    expect(await updatePassword(form('é'.repeat(37)))).toMatchObject({ success: false });
    expect(m.createClient).not.toHaveBeenCalled();
  });
  it('activates a verified new account without creating or hashing local credentials', async () => {
    expect(await updatePassword(form())).toEqual({ success: true });
    expect(m.updateUser).toHaveBeenCalledWith({ password: 'TestPassword123!' });
    expect(m.hash).not.toHaveBeenCalled();
    expect(m.localUpdate).not.toHaveBeenCalled();
  });
  it('updates only the existing local record with its previously resolved identifier', async () => {
    m.localFind.mockResolvedValue({ id: 'legacy-1' });
    expect(await updatePassword(form())).toEqual({ success: true });
    expect(m.localUpdate).toHaveBeenCalledWith({ where: { id: 'legacy-1', email: user.email }, data: { password: 'test-hash' } });
  });
  it('does not synchronize a mismatched provider response', async () => {
    m.updateUser.mockResolvedValue({ data: { user: { ...user, id: 'different' } }, error: null });
    expect(await updatePassword(form())).toMatchObject({ success: false });
    expect(m.localFind).not.toHaveBeenCalled();
  });
  it('redacts provider failures and does not touch local credentials', async () => {
    m.updateUser.mockResolvedValue({ data: { user: null }, error: new Error('PRIVATE_PROVIDER_DETAIL') });
    const result = await updatePassword(form());
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_PROVIDER_DETAIL');
    expect(m.localFind).not.toHaveBeenCalled();
  });
});
