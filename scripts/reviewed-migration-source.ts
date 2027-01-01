import { createHash } from 'node:crypto';

// Transaction-boundary review only, not approval to install or evidence of
// production schema compatibility. New or changed sources require review.
export const reviewedMigrationSources = Object.freeze([
  Object.freeze({ path: 'prisma/migrations/20261105140000_client_directory/migration.sql', sha256: 'f399a43a9da20e8ec3b056d340f2b68a76455bdf416a8f07ff10e13b73495d83', wrapped: false }),
  Object.freeze({ path: 'prisma/migrations/20261105150000_account_names_per_client/migration.sql', sha256: '24152da7e53939b0da33d84a2e99b9047c5e9eda57e25f8fc0afa2cc62918eaf', wrapped: false }),
  Object.freeze({ path: 'prisma/migrations/20261105180000_client_directory/migration.sql', sha256: 'bbc4ebaa58517de36ed61b932ca0cd4231698c073cde78fbaa00285c0a8eb3ea', wrapped: false }),
  Object.freeze({ path: 'prisma/migrations/20261108143000_roleplay_audio_job_queue/migration.sql', sha256: 'bbcf521f0cb0dc1d399e9f19793b0c5e812ce06c6f69bfde510e8c89994e6e0a', wrapped: false }),
  Object.freeze({ path: 'prisma/migrations/20261108170000_roleplay_base_audio_path/migration.sql', sha256: 'e1a0b5ed1e329d3a8746a4282f2fc0f88d6a6817fd2e172648d39d33a4ffd898', wrapped: false }),
  Object.freeze({ path: 'prisma/migrations/20261108120000_operational_account_holder_details/migration.sql', sha256: '6ba25cc7e70d15e4f44291b6212fd80afb16488a1789a24f8e2deb801a3c5a3b', wrapped: false }),
  Object.freeze({ path: 'prisma/migrations/20261111090000_call_production_ledger/migration.sql', sha256: 'cdd5a7b9ec10afed5e3b13c7a2ffff3fd0203825839626a035ac78ae2f70722d', wrapped: false }),
  Object.freeze({ path: 'prisma/migrations/20261112220000_roleplay_library_archives/migration.sql', sha256: '647487751cd4edad8f4a92ecc5e0cc698cfe36a07d3dd32868cf31d5c28c060a', wrapped: false }),
  Object.freeze({ path: 'prisma/migrations/20261114233000_roleplay_studio_turn_metadata/migration.sql', sha256: 'f0fb44e8473f6dc415e6b718c9a41fba144806c766ece8752c7086a46af94a17', wrapped: false }),
  Object.freeze({ path: 'prisma/migrations/20261026_roleplay_candidate_active_session_unique/migration.sql', sha256: 'bfc01b9338a9da049ba20901446be0a778415c84570d1ad1d5f9cf172312d498', wrapped: true }),
]);

export class MigrationSourceReviewError extends Error {
  constructor() {
    super('SQL no reconocido por la revisión transaccional. No se abrió una conexión; revisa el manifiesto y el procedimiento de instalación.');
    this.name = 'MigrationSourceReviewError';
  }
}

/** A COMMIT attempt failed; its durable outcome must be checked independently. */
export class MigrationCommitUncertainError extends Error {
  readonly originalError: unknown;

  constructor(originalError: unknown) {
    super('Resultado de COMMIT incierto. No reintentes ni apliques otras migraciones hasta reconciliar el estado de la base de datos.');
    this.name = 'MigrationCommitUncertainError';
    this.originalError = originalError;
  }
}

/** Only exact reviewed bytes are accepted. Not a general SQL parser.
 * The one reviewed wrapper has standalone outer BEGIN/COMMIT. Keep the
 * original migration intact; only the execution copy loses that wrapper.
 */
export function prepareReviewedMigrationSql(path: string, source: string): string {
  const entry = reviewedMigrationSources.find(item => item.path === path);
  // Git may check out these reviewed files with CRLF on Windows. Normalize
  // line endings only, then hash the canonical LF bytes recorded in the
  // manifest. All SQL content and ordering remain byte-for-byte reviewed.
  const canonicalSource = source.replace(/\r\n/g, '\n');
  if (!entry || createHash('sha256').update(canonicalSource, 'utf8').digest('hex') !== entry.sha256) {
    throw new MigrationSourceReviewError();
  }
  if (!entry.wrapped) return canonicalSource;
  const lines = canonicalSource.split('\n');
  const first = lines.findIndex(line => line.trim() && !line.trim().startsWith('--'));
  let last = lines.length - 1;
  while (last >= 0 && lines[last].trim() === '') last--;
  if (first < 0 || last <= first || lines[first] !== 'BEGIN;' || lines[last] !== 'COMMIT;') {
    throw new MigrationSourceReviewError();
  }
  return lines.filter((_, i) => i !== first && i !== last).join('\n');
}

/** Trusted caller must supply the reviewed source path and original SQL,
 * and a dedicated, connected client with no existing transaction. No retry:
 * a lost COMMIT acknowledgement requires independent reconciliation.
 */
export async function executeReviewedMigrationTransaction(
  client: { query(sql: string): Promise<unknown> },
  path: string,
  source: string,
): Promise<void> {
  const executionSql = prepareReviewedMigrationSql(path, source);
  await client.query('BEGIN');
  let commitAttempted = false;
  try {
    await client.query('SELECT pg_advisory_xact_lock(194, 20261105)');
    await client.query(executionSql);
    commitAttempted = true;
    const result = await client.query('COMMIT');
    // PostgreSQL can acknowledge COMMIT with a ROLLBACK command tag
    // when the transaction is already aborted. A fulfilled promise alone
    // does not prove a commit; reject missing or unexpected tags too.
    if (!result || typeof result !== 'object' || Array.isArray(result) ||
        (result as { command?: unknown }).command !== 'COMMIT') {
      throw new Error('Expected PostgreSQL COMMIT command tag');
    }
  } catch (error) {
    // Cleanup is best effort; it cannot undo an already durable COMMIT.
    try { await client.query('ROLLBACK'); } catch { /* preserve primary error */ }
    if (commitAttempted) throw new MigrationCommitUncertainError(error);
    throw error;
  }
}
