// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({ createServerClient: vi.fn(), getUser: vi.fn() }));
vi.mock('@supabase/ssr', () => ({ createServerClient: m.createServerClient }));

import { updateSession } from '../middleware';

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://synthetic.example.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'synthetic-public-key');
  m.createServerClient.mockReturnValue({ auth: { getUser: m.getUser } });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('middleware provider error privacy', () => {
  it.each([
    [new Error('SYNTHETIC_PRIVATE_DETAIL'), 'Error'],
    [{ message: 'SYNTHETIC_PRIVATE_DETAIL', context: 'SYNTHETIC_PRIVATE_CONTEXT' }, 'UnknownError'],
  ])('redacts unexpected provider errors and keeps the session unauthenticated', async (failure, category) => {
    m.getUser.mockRejectedValueOnce(failure);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await updateSession(new NextRequest('https://app.example.test/admin'));
    expect(result.hasValidSession).toBe(false);
    expect(result.response.status).toBe(307);
    expect(new URL(result.response.headers.get('location')!).pathname).toBe('/login');
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '🔴 [MIDDLEWARE] Unexpected Supabase auth error:', category,
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SYNTHETIC_PRIVATE');
  });

  it('keeps an authenticated session valid', async () => {
    m.getUser.mockResolvedValueOnce({ data: { user: { id: 'synthetic-user' } }, error: null });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await updateSession(new NextRequest('https://app.example.test/admin'));
    expect(result.hasValidSession).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });
});
