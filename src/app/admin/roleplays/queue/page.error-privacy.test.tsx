// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  default: {
    roleplaySession: { findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
    rbacUser: { findMany: vi.fn() },
  },
}));

import prisma from '@/lib/prisma';
import AdminRoleplayQueuePage from './page';

function mockHealthyDatabase() {
  vi.mocked(prisma.roleplaySession.findMany).mockResolvedValue([]);
  vi.mocked(prisma.roleplaySession.count).mockResolvedValue(0);
  vi.mocked(prisma.roleplaySession.groupBy).mockResolvedValue([] as never);
  vi.mocked(prisma.rbacUser.findMany).mockResolvedValue([]);
}

function collectDomEventHandlers(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) {
    node.forEach((child) => collectDomEventHandlers(child, found));
    return found;
  }
  if (node && typeof node === 'object') {
    const element = node as { type?: unknown; props?: Record<string, unknown> };
    if (typeof element.type === 'string' && element.props) {
      for (const [key, value] of Object.entries(element.props)) {
        if (key.startsWith('on') && typeof value === 'function') {
          found.push(`${element.type}:${key}`);
        }
      }
    }
    if (element.props?.children) collectDomEventHandlers(element.props.children, found);
  }
  return found;
}

describe('Admin roleplay QA queue error boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHealthyDatabase();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('degrades to a safe message instead of failing the server render when the queue query fails', async () => {
    const secret = 'FAKE_DB_PASSWORD_IN_ERROR';
    const error = new Error('postgresql://private:' + secret + '@db.invalid');
    error.stack = 'https://storage.invalid/audio?token=FAKE_PRIVATE_SIGNATURE';
    vi.mocked(prisma.roleplaySession.findMany).mockRejectedValueOnce(error);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    const html = renderToStaticMarkup(await AdminRoleplayQueuePage({
      searchParams: Promise.resolve({}),
    }));

    expect(html).toContain('Cola de Evaluación QA');
    expect(html).toContain('No se pudo cargar la cola de evaluación');
    expect(html).toContain('role="alert"');
    expect(log).toHaveBeenCalledWith(
      '[ADMIN ROLEPLAY QUEUE] Failed to load evaluation queue:', 'Error',
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(log.mock.calls)).not.toContain('FAKE_PRIVATE_SIGNATURE');
  });

  it('redacts arbitrary non-Error rejections', async () => {
    vi.mocked(prisma.roleplaySession.groupBy).mockRejectedValueOnce({
      token: 'FAKE_ARBITRARY_SECRET', message: 'private',
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    const html = renderToStaticMarkup(await AdminRoleplayQueuePage({
      searchParams: Promise.resolve({}),
    }));

    expect(html).toContain('No se pudo cargar la cola de evaluación');
    expect(log).toHaveBeenCalledWith(
      '[ADMIN ROLEPLAY QUEUE] Failed to load evaluation queue:', 'UnknownError',
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('FAKE_ARBITRARY_SECRET');
  });

  it('keeps the queue available when only the evaluator lookup fails', async () => {
    vi.mocked(prisma.rbacUser.findMany).mockRejectedValueOnce(new Error('rbac unavailable'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    const html = renderToStaticMarkup(await AdminRoleplayQueuePage({
      searchParams: Promise.resolve({}),
    }));

    expect(html).toContain('Sesiones pendientes de evaluación');
    expect(html).toContain('No hay sesiones en cola con los filtros actuales.');
    expect(html).not.toContain('role="alert"');
    expect(log).toHaveBeenCalledWith(
      '[ADMIN ROLEPLAY QUEUE] Failed to load evaluators:', 'Error',
    );
  });

  it('renders the healthy empty queue without a warning', async () => {
    const html = renderToStaticMarkup(await AdminRoleplayQueuePage({
      searchParams: Promise.resolve({}),
    }));
    expect(html).toContain('No hay sesiones en cola con los filtros actuales.');
    expect(html).not.toContain('role="alert"');
  });

  it('does not emit inline event handlers from the Server Component', async () => {
    const element = await AdminRoleplayQueuePage({
      searchParams: Promise.resolve({}),
    });

    expect(collectDomEventHandlers(element)).toEqual([]);
  });
});
