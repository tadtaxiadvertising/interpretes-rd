// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  actor: vi.fn(), profile: vi.fn(), update: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn(), isSupabaseConfigError: () => false }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseServiceRoleKey: vi.fn() }));
vi.mock('@/lib/supabase/auth-users', () => ({ inviteCandidateAuthUser: vi.fn(), repairAuthUser: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ default: {
  userProfile: { findUnique: m.profile, update: m.update },
}}));
vi.mock('@/lib/auth/current-actor', () => ({ getCurrentActor: m.actor }));
import { getCurrentProfile } from '../auth';
import { PROTECTED_ADMIN_EMAILS } from '@/lib/admin-identity';

beforeEach(() => {
  vi.resetAllMocks();
  m.actor.mockResolvedValue({ profileId: 'synthetic-profile' });
  m.profile.mockResolvedValue({
    id: 'synthetic-profile', email: 'person@example.test', role: 'interpreter',
    interpreterId: 42, displayName: 'Synthetic', onboardingComplete: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
  });
});

describe('current profile read-only contract', () => {
  it('preserves the ordinary profile projection without writes', async () => {
    expect(await getCurrentProfile()).toMatchObject({
      id: 'synthetic-profile', role: 'interpreter', interpreter_id: 42,
    });
    expect(m.update).not.toHaveBeenCalled();
  });

  it('preserves the existing protected administrator projection without persisting role or link changes', async () => {
    m.profile.mockResolvedValueOnce({
      id: 'synthetic-profile', email: PROTECTED_ADMIN_EMAILS[0],
      role: 'interpreter', interpreterId: 42,
    });
    expect(await getCurrentProfile()).toMatchObject({
      role: 'admin', interpreter_id: null,
    });
    expect(m.update).not.toHaveBeenCalled();
  });

  it('returns null without database work for an actor without a profile', async () => {
    m.actor.mockResolvedValueOnce({ profileId: null });
    expect(await getCurrentProfile()).toBeNull();
    expect(m.profile).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
  });

  it('returns null without writes when the profile no longer exists', async () => {
    m.profile.mockResolvedValueOnce(null);
    expect(await getCurrentProfile()).toBeNull();
    expect(m.update).not.toHaveBeenCalled();
  });
});
