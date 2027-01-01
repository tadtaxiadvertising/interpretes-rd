// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('roleplay advisory locks: Prisma-compatible result shape', () => {
  it.each([
    {
      label: 'bulk roleplay assignment route and its transaction service',
      paths: [
        'src/app/api/admin/roleplays/route.ts',
        'src/lib/roleplay/bulk-assignment-transaction.ts',
      ],
      minimumLocks: 5,
    },
    {
      label: 'roleplay library route',
      paths: ['src/app/api/admin/roleplays/library/[fingerprint]/route.ts'],
      minimumLocks: 3,
    },
  ] as const)('projects a supported scalar in $label', ({ paths, minimumLocks }) => {
    const sources = paths.map((path) => readFileSync(resolve(process.cwd(), path), 'utf8'));
    if (paths.length > 1) {
      expect(sources[0]).toContain("from '@/lib/roleplay/bulk-assignment-transaction'");
      expect(sources[0]).toContain('publishBulkRoleplayAssignments(');
    }
    // Check the SQL prefix independently of nested TypeScript template values.
    const locks = sources.flatMap((source) =>
      [...source.matchAll(/\$queryRaw`([^\n]*pg_advisory_xact_lock[^\n]*)/g)],
    );
    expect(locks.length).toBeGreaterThanOrEqual(minimumLocks);
    for (const [, sql] of locks) {
      expect(sql).toMatch(/^SELECT 1 AS locked FROM \(SELECT pg_advisory_xact_lock\(hashtextextended\(/);
      expect(sql).toContain('AS acquired_lock');
    }
    for (const source of sources) {
      expect(source).not.toMatch(/\$queryRaw`\s*SELECT\s+pg_advisory_xact_lock\(/);
    }
  });
});
