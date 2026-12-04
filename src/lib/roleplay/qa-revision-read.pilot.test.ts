// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { readRoleplayQaRevisionEvidence } from './qa-revision-read';

const enabled = process.env.CI === 'true' && process.env.GITHUB_ACTIONS === 'true' &&
  process.env.ROLEPLAY_ISOLATED_QA_REVISION_PILOT === 'true' && process.env.NODE_ENV !== 'production';

describe.skipIf(!enabled)('isolated QA revision reader Prisma pilot', () => {
  it('decodes actual PostgreSQL arrays, dates and JSON through the application adapter', async () => {
    // Deliberately no environment-derived database URL or application singleton.
    const db = new PrismaClient({ adapter: new PrismaPg({
      host: '127.0.0.1', port: 5432, database: 'roleplay_qa_revision_test',
      user: 'postgres', password: 'isolated-ci-fixture-only', ssl: false,
      connectionTimeoutMillis: 5000, statement_timeout: 10000, max: 1,
    }) });
    try {
      const identity = await db.$queryRaw<{ name: string; port: number }[]>`
        SELECT current_database() AS name, inet_server_port() AS port
      `;
      expect(identity).toEqual([{ name: 'roleplay_qa_revision_test', port: 5432 }]);
      const verified = await readRoleplayQaRevisionEvidence(db, 'session-a', 5);
      expect(verified).toMatchObject({
        verified: true, revision: 3,
        original: { totalScore: 80, passed: true },
        effective: { totalScore: 96, passed: true },
        activationAuthorized: false,
      });
      expect(await readRoleplayQaRevisionEvidence(db, 'session-a', 6)).toMatchObject({ verified: false });
      expect(await readRoleplayQaRevisionEvidence(db, 'missing', 5)).toMatchObject({ verified: false });
      expect(await readRoleplayQaRevisionEvidence(db, 'session-b', 6)).toMatchObject({ verified: false });
      expect(await readRoleplayQaRevisionEvidence(db, 'session-unrevised', 5)).toMatchObject({
        verified: true, revision: 0, effective: { totalScore: 80, passed: true }, activationAuthorized: false,
      });
      // Read-only: the original and revision count must remain unchanged.
      expect(await db.$queryRaw<{ total: number; count: number }[]>`
        SELECT (q.total_score*100)::integer AS total,
          (SELECT count(*)::integer FROM public.roleplay_qa_revisions WHERE session_id='session-a') AS count
        FROM public.qa_scores q WHERE q.id=1
      `).toEqual([{ total: 8000, count: 3 }]);
    } finally {
      await db.$disconnect();
    }
  }, 30000);
});
