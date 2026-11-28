// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('roleplay advisory locks: Prisma-compatible result shape', () => {
  it.each([
    ['src/app/api/admin/roleplays/route.ts', 5],
    ['src/app/api/admin/roleplays/library/[fingerprint]/route.ts', 3],
  ] as const)('projects a supported scalar in %s', (path, minimumLocks) => {
    const source = readFileSync(resolve(process.cwd(), path), 'utf8');
    // Check the SQL prefix independently of nested TypeScript template values.
    const locks = [...source.matchAll(/\$queryRaw`([^\n]*pg_advisory_xact_lock[^\n]*)/g)];
    expect(locks.length).toBeGreaterThanOrEqual(minimumLocks);
    for (const [, sql] of locks) {
      expect(sql).toMatch(/^SELECT 1 AS locked FROM \(SELECT pg_advisory_xact_lock\(hashtextextended\(/);
      expect(sql).toContain('AS acquired_lock');
    }
    expect(source).not.toMatch(/\$queryRaw`\s*SELECT\s+pg_advisory_xact_lock\(/);
  });
});
