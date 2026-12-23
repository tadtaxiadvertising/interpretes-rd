// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HomePage from './page';
import { makeIdentityEntryCases } from '@/test/fixtures/platform-data';


vi.mock('@/lib/identity/resolve-user', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/identity/resolve-user')>();
  return { ...actual, resolveCurrentIdentity: vi.fn() };
});

vi.mock('@/components/ThemeSwitcher', () => ({
  ThemeSwitcher: () => <span>Tema</span>,
}));

import { resolveCurrentIdentity } from '@/lib/identity/resolve-user';

describe('Root entry routing with synthetic identities', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolveCurrentIdentity).mockResolvedValue(null);
    vi.mocked(redirect).mockImplementation(((url: string) => {
      throw new Error(`NEXT_REDIRECT:${url}`);
    }) as never);
  });

  it('renders the public landing page without portal registry metrics for anonymous visitors', async () => {
    const html = renderToStaticMarkup(await HomePage());

    expect(html).toContain('Tu inglés puede abrirte');
    expect(html).toContain('+6,000');
    expect(html).toContain('+2,500');
    expect(html).toContain('Pagos mensuales');
    expect(html).toContain('Cifras históricas informadas');
    expect(html).toContain('href="/postular"');
    expect(html).not.toContain('Registros del portal:');
    expect(html).not.toContain('intérpretes registrados');
    expect(html).not.toContain('cuentas con producción en los últimos 5 años');
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each(
    makeIdentityEntryCases().map((entry) => [entry.name, entry] as const),
  )('%s', async (_name, entry) => {
    vi.mocked(resolveCurrentIdentity).mockResolvedValue(entry.identity);

    await expect(HomePage()).rejects.toThrow(`NEXT_REDIRECT:${entry.expected}`);

    expect(redirect).toHaveBeenCalledWith(entry.expected);
  });
});
