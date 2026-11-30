// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDate } from '@/lib/utils';
import {
  makeQueueFixtures,
  type QueueSessionFixture,
} from '@/test/fixtures/platform-data';

vi.mock('@/lib/prisma', () => ({
  default: {
    roleplaySession: { findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
    rbacUser: { findMany: vi.fn() },
  },
}));

import prisma from '@/lib/prisma';
import AdminRoleplayQueuePage from './page';

function mockQueueData(
  sessions: QueueSessionFixture[],
  total = sessions.length,
) {
  const fixtures = makeQueueFixtures();
  vi.mocked(prisma.roleplaySession.findMany).mockResolvedValue(sessions as never);
  vi.mocked(prisma.roleplaySession.count).mockResolvedValue(total);
  vi.mocked(prisma.roleplaySession.groupBy).mockResolvedValue(
    fixtures.stats as never,
  );
  vi.mocked(prisma.rbacUser.findMany).mockResolvedValue(
    fixtures.evaluators as never,
  );
  return fixtures;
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

describe('Admin roleplay QA queue with synthetic rows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders interpreter and candidate rows with stable dates, scores and actions', async () => {
    const fixtures = mockQueueData(makeQueueFixtures().sessions);

    const html = renderToStaticMarkup(
      await AdminRoleplayQueuePage({ searchParams: Promise.resolve({}) }),
    );

    expect(html).toContain('Sesiones pendientes de evaluación (3)');
    expect(html).toContain('Ana Carlos');
    expect(html).toContain('ana.carlos@fixture.test');
    expect(html).toContain('EXT-1001');
    expect(html).toContain('Prioridad 2');
    expect(html).toContain('Pedro Soto');
    expect(html).toContain('pedro.soto@fixture.test');
    expect(html).toContain('Evaluadora Uno');
    expect(html).toContain('Evaluador Dos');
    expect(html).toContain('Reclamar');
    expect(html).toContain('Continuar');
    expect(html).toContain('Ver Evaluación');
    expect(html).toContain('1 / 2');
    expect(html).toContain(formatDate(fixtures.sessions[0].submittedAt!));
    expect(html).not.toContain('No hay sesiones en cola con los filtros actuales.');
    expect(html).not.toContain('role="alert"');
  });

  it('applies filters, sort and pagination without leaking raw event handlers', async () => {
    const fixtures = makeQueueFixtures();
    mockQueueData([fixtures.sessions[1]], 21);

    const html = renderToStaticMarkup(
      await AdminRoleplayQueuePage({
        searchParams: Promise.resolve({
          status: 'UNDER_REVIEW',
          participantType: 'candidate',
          search: 'Pedro',
          page: 1,
          sortBy: 'submittedAt',
          sortOrder: 'asc',
        }),
      }),
    );

    const findManyCall = vi.mocked(prisma.roleplaySession.findMany).mock
      .calls[0][0] as {
      where: Record<string, unknown>;
      orderBy: Record<string, string>;
      take: number;
      skip: number;
    };
    const countWhere = vi.mocked(prisma.roleplaySession.count).mock.calls[0][0]
      .where;

    expect(findManyCall.where).toMatchObject({
      status: 'UNDER_REVIEW',
      recruitmentCandidateId: { not: null },
    });
    expect(findManyCall.where.OR).toEqual([
      { interpreter: { name: { contains: 'Pedro', mode: 'insensitive' } } },
      {
        interpreter: { emailCorporativo: { contains: 'Pedro', mode: 'insensitive' } },
      },
      {
        recruitmentCandidate: { name: { contains: 'Pedro', mode: 'insensitive' } },
      },
      {
        recruitmentCandidate: { email: { contains: 'Pedro', mode: 'insensitive' } },
      },
    ]);
    expect(findManyCall.orderBy).toEqual({ submittedAt: 'asc' });
    expect(findManyCall.take).toBe(20);
    expect(findManyCall.skip).toBe(0);
    expect(countWhere).toEqual(findManyCall.where);
    expect(html).toContain('Mostrando 1 - 20 de 21');
    expect(html).toContain(
      'href="/admin/roleplays/queue?page=2&amp;status=UNDER_REVIEW&amp;participantType=candidate&amp;search=Pedro"',
    );
  });

  it('keeps populated rows free of inline DOM handlers in the Server Component', async () => {
    mockQueueData(makeQueueFixtures().sessions);

    const element = await AdminRoleplayQueuePage({
      searchParams: Promise.resolve({}),
    });

    expect(collectDomEventHandlers(element)).toEqual([]);
  });
});
