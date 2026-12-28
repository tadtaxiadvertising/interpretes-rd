// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MigrationSourceReviewError,
  prepareReviewedMigrationSql,
  reviewedMigrationSources,
} from '../../scripts/reviewed-migration-source';

describe('reviewed migration source portability', () => {
  const entry = reviewedMigrationSources.find(source =>
    source.path === 'prisma/migrations/20261108143000_roleplay_audio_job_queue/migration.sql');

  it('accepts the exact reviewed SQL when Git checks it out with CRLF', () => {
    expect(entry).toBeDefined();
    const source = readFileSync(entry!.path, 'utf8').replace(/\r\n/g, '\n');
    const windowsCheckout = source.replace(/\n/g, '\r\n');
    expect(prepareReviewedMigrationSql(entry!.path, windowsCheckout)).toBe(source);
  });

  it('still rejects SQL changes after line-ending normalization', () => {
    expect(entry).toBeDefined();
    const source = readFileSync(entry!.path, 'utf8').replace(/\r\n/g, '\n');
    const changed = source.replace(/\n/g, '\r\n').replace('CREATE TABLE', 'CREATE TABLEX');
    expect(() => prepareReviewedMigrationSql(entry!.path, changed))
      .toThrow(MigrationSourceReviewError);
  });
});
