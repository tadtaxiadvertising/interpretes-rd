// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { prepareReviewedMigrationSql, reviewedMigrationSources, MigrationSourceReviewError, executeReviewedMigrationTransaction, MigrationCommitUncertainError } from './reviewed-migration-source';

describe('reviewed migration transaction boundaries', () => {
  it('binds all nine frozen workflow files and the historical candidate migration to exact bytes', () => {
    const workflow = readFileSync('.github/workflows/deploy.yml', 'utf8');
    const paths = [...workflow.matchAll(/npm run migrate -- (prisma\/migrations\/[^ ]+\/migration\.sql) --apply --transaction/g)].map(m => m[1]);
    expect(paths).toHaveLength(9);
    expect(reviewedMigrationSources).toHaveLength(10);
    for (const path of paths) {
      const source = readFileSync(path, 'utf8');
      expect(prepareReviewedMigrationSql(path, source)).toBe(source);
    }
  });

  it('removes only the known historical outer wrapper, retaining the DO block and index statement', () => {
    const entry = reviewedMigrationSources.find(item => item.wrapped)!;
    const source = readFileSync(entry.path, 'utf8');
    const actual = prepareReviewedMigrationSql(entry.path, source);
    expect(actual).toBe(source.replace('\nBEGIN;\n', '\n').replace('\nCOMMIT;\n', '\n'));
    expect(actual).toContain('DO $preflight$');
    expect(actual).toContain('CREATE UNIQUE INDEX IF NOT EXISTS roleplay_candidate_active_session_key');
  });

  it('accepts CRLF checkouts while rejecting altered SQL, inline commits, aliases and unreviewed files', () => {
    const entry = reviewedMigrationSources[0];
    const source = readFileSync(entry.path, 'utf8');
    expect(prepareReviewedMigrationSql(entry.path, source.replace(/\n/g, '\r\n'))).toBe(source);
    for (const changed of [source + '\n', source + 'COMMIT; SELECT 1;', 'BEGIN;\n' + source + '\nCOMMIT;']) {
      expect(() => prepareReviewedMigrationSql(entry.path, changed)).toThrow(MigrationSourceReviewError);
    }
    expect(() => prepareReviewedMigrationSql('scripts/migrations/unreviewed.sql', source)).toThrow(MigrationSourceReviewError);
    expect(() => prepareReviewedMigrationSql(reviewedMigrationSources[1].path, source)).toThrow(MigrationSourceReviewError);
    expect(() => prepareReviewedMigrationSql('./'+entry.path, source)).toThrow(MigrationSourceReviewError);
  });

  it('keeps the review ahead of connection creation and executes only the reviewed copy', () => {
    const runner = readFileSync('scripts/run-migration.ts','utf8');
    expect(runner.indexOf('prepareReviewedMigrationSql(reviewedPath, sql)')).toBeGreaterThan(runner.indexOf('if (!apply)'));
    expect(runner.indexOf('prepareReviewedMigrationSql(reviewedPath, sql)')).toBeLessThan(runner.indexOf('const client = new Client('));
    expect(runner).toContain('await executeReviewedMigrationTransaction(client, reviewedPath, sql)');
    const transaction = readFileSync('scripts/reviewed-migration-source.ts','utf8');
    expect(transaction).toContain('const executionSql = prepareReviewedMigrationSql(path, source)');
    expect(transaction).toContain('await client.query(executionSql)');
    expect(runner).not.toContain('await client.query(sql)');
  });
});

describe('reviewed migration uncertain COMMIT', () => {
  const entry = reviewedMigrationSources.find(item => item.wrapped)!;
  const source = readFileSync(entry.path, 'utf8');
  const executionSql = prepareReviewedMigrationSql(entry.path, source);
  const lock = 'SELECT pg_advisory_xact_lock(194, 20261105)';

  it('preserves pre-COMMIT errors even if rollback cleanup fails', async () => {
    const failure = new Error('synthetic SQL failure');
    const calls: string[] = [];
    const client = { async query(sql: string) {
      calls.push(sql);
      if (sql === executionSql) throw failure;
      if (sql === 'ROLLBACK') throw new Error('synthetic cleanup failure');
    } };
    await expect(executeReviewedMigrationTransaction(client, entry.path, source)).rejects.toBe(failure);
    expect(calls).toEqual(['BEGIN', lock, executionSql, 'ROLLBACK']);
  });

  it('never retries a failed COMMIT and preserves uncertainty even when rollback fails', async () => {
    const calls: string[] = [];
    const client = { async query(sql: string) {
      calls.push(sql);
      if (sql === 'COMMIT') throw new Error('synthetic connection loss');
      if (sql === 'ROLLBACK') throw new Error('synthetic cleanup failure');
    } };
    await expect(executeReviewedMigrationTransaction(client, entry.path, source))
      .rejects.toBeInstanceOf(MigrationCommitUncertainError);
    expect(calls).toEqual(['BEGIN', lock, executionSql, 'COMMIT', 'ROLLBACK']);
  });

  it('does not query the database for unreviewed SQL', async () => {
    const calls: string[] = [];
    const client = { async query(sql: string) { calls.push(sql); } };
    await expect(executeReviewedMigrationTransaction(client, entry.path, source + '\n'))
      .rejects.toBeInstanceOf(MigrationSourceReviewError);
    expect(calls).toEqual([]);
  });

  it.each([
    { response: { command: 'ROLLBACK' } },
    { response: { command: 'SELECT' } },
    { response: {} },
    { response: undefined },
    { response: null },
    { response: [{ command: 'COMMIT' }] },
  ])(
    'requires an explicit COMMIT command tag (%j)',
    async ({ response }) => {
      const calls: string[] = [];
      const client = { async query(sql: string) {
        calls.push(sql);
        return sql === 'COMMIT' ? response : undefined;
      } };
      await expect(executeReviewedMigrationTransaction(client, entry.path, source))
        .rejects.toBeInstanceOf(MigrationCommitUncertainError);
      expect(calls).toEqual(['BEGIN', lock, executionSql, 'COMMIT', 'ROLLBACK']);
    },
  );

  it('does not retry or roll back an acknowledged COMMIT', async () => {
    const calls: string[] = [];
    const client = { async query(sql: string) {
      calls.push(sql);
      return { command: sql === 'COMMIT' ? 'COMMIT' : 'OTHER' };
    } };
    await executeReviewedMigrationTransaction(client, entry.path, source);
    expect(calls).toEqual(['BEGIN', lock, executionSql, 'COMMIT']);
  });
});
