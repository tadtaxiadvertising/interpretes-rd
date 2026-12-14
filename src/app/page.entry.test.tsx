// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HomePage from './page';
import {
  makeIdentityEntryCases,
  makeLandingStats,
} from '@/test/fixtures/platform-data';

vi.mock('@/lib/stats/landing-stats', () => ({
  getLandingStats: vi.fn(),
}));

vi.mock('@/lib/identity/resolve-user', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/identity/resolve-user')>();
  return { ...actual, resolveCurrentIdentity: vi.fn() };
});

vi.mock('@/components/ThemeSwitcher', () => ({
  ThemeSwitcher: () => <span>Tema</span>,
}));

import { resolveCurrentIdentity } from '@/lib/identity/resolve-user';
import { getLandingStats } from '@/lib/stats/landing-stats';

describe('Root entry routing with synthetic identities', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getLandingStats).mockResolvedValue(makeLandingStats());
    vi.mocked(resolveCurrentIdentity).mockResolvedValue(null);
    vi.mocked(redirect).mockImplementation(((url: string) => {
      throw new Error(`NEXT_REDIRECT:${url}`);
    }) as never);
  });

  it('renders the public landing page with synthetic stats for anonymous visitors', async () => {
    const html = renderToStaticMarkup(await HomePage());

    const formattedInterpreters = new Intl.NumberFormat('es-DO').format(1234);

    expect(html).toContain('Tu inglés puede abrirte');
    expect(html).toContain('+6,000');
    expect(html).toContain('+2,500');
    expect(html).toContain('Pagos mensuales');
    expect(html).toContain('Cifras históricas informadas');
    expect(html).toContain('Registros del portal:');
    expect(html).toContain('href="/postular"');
    expect(html).toContain(formattedInterpreters);
    expect(html).toContain('567');
    expect(redirect).not.toHaveBeenCalled();
  });

  it('keeps the historical figures separate when live statistics are unavailable', async () => {
    vi.mocked(getLandingStats).mockResolvedValue(null);
    const html = renderToStaticMarkup(await HomePage());
    expect(html).toContain('+6,000');
    expect(html).toContain('+2,500');
    expect(html).not.toContain('Registros del portal:');
  });

  it.each(
    makeIdentityEntryCases().map((entry) => [entry.name, entry] as const),
  )('%s', async (_name, entry) => {
    vi.mocked(resolveCurrentIdentity).mockResolvedValue(entry.identity);

    await expect(HomePage()).rejects.toThrow(`NEXT_REDIRECT:${entry.expected}`);

    expect(redirect).toHaveBeenCalledWith(entry.expected);
    expect(getLandingStats).not.toHaveBeenCalled();
  });
});
