import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { readRoleplayCreationCiTarget } from '../roleplay-creation-ci-target.mjs';

const root = process.cwd();
const stagedDir = resolve(root, 'docs/operations/staged-sql');
const migrationDir = resolve(root, 'prisma/migrations');
const drafts = [
  'call-submission-idempotency.sql',
  'call-submission-session-ownership.sql',
];

test('call idempotency DDL is staged outside Prisma auto-discovered migrations', () => {
  for (const name of drafts) {
    const staged = resolve(stagedDir, name);
    assert.equal(existsSync(staged), true, 'Staged DDL proposal must exist');
    assert.match(readFileSync(staged, 'utf8'), /STAGED ONLY/);
  }

  // A future "prisma migrate deploy" applies pending migration.sql files
  // regardless of whether the explicit CI deploy workflow names them.
  const entries = readdirSync(migrationDir, { recursive: true }).map(String);
  const forbidden = entries.filter(name =>
    /call_submission_(?:idempotency|session_ownership)/i.test(name),
  );
  assert.deepEqual(forbidden, [], 'Unapproved call idempotency migrations must not be discoverable by Prisma');

  // Renaming a migration folder must not bypass the safety gate. Examine
  // contents of every auto-discovered migration.sql, regardless of its name.
  for (const relative of entries) {
    if (!relative.endsWith('migration.sql')) continue;
    const sql = readFileSync(resolve(migrationDir, relative), 'utf8');
    assert.doesNotMatch(sql, /call_submission_keys/i,
      'Backend call idempotency schema is not approved for Prisma auto-deploy');
  }
});

test('isolated verifier reads only staged SQL and rolls back its changes', () => {
  const verifier = readFileSync(
    resolve(root, 'scripts/verify-call-submission-idempotency-migration.ts'), 'utf8',
  );
  for (const filename of drafts) {
    assert.ok(verifier.includes('docs/operations/staged-sql/' + filename));
  }
  assert.ok(verifier.includes('readRoleplayCreationCiTarget(process.env)'));
  assert.match(verifier, /new Client\(requireDisposableDatabase\(\)\)/);
  assert.doesNotMatch(verifier, /connectionString:/);
  assert.ok(verifier.includes("await client.query('ROLLBACK')"));
  assert.ok(verifier.includes('readCallKeyCatalog(client)'));
  assert.ok(verifier.includes("completeState !== 'complete'"));
  assert.ok(verifier.includes("!== 'partial'"));
  assert.ok(verifier.includes("!== 'absent'"));
  assert.doesNotMatch(verifier, /prisma\/migrations\/20261118\d+_call_submission/);
});

test('production deploy keeps staged DDL out of migration steps', () => {
  const deploy = readFileSync(resolve(root, '.github/workflows/deploy.yml'), 'utf8');
  assert.match(deploy, /Verify proposed call submission idempotency schema \(isolated only\)/);
  assert.match(deploy, /Verify idempotency catalog classifier/);
  assert.match(deploy, /npx vitest run scripts\/call-idempotency-schema-state\.test\.ts/);
  assert.match(deploy, /Verify read-only idempotency catalog inspection \(isolated PostgreSQL\)/);
  assert.match(deploy, /npx tsx scripts\/inspect-call-idempotency-schema\.ts --check-only/);
  assert.doesNotMatch(deploy, /(?:npm run migrate|prisma migrate deploy).*?(?:call-submission|call_submission)/);
});

test('the operational schema diagnostic cannot write or apply staged DDL', () => {
  const inspector = readFileSync(
    resolve(root, 'scripts/inspect-call-idempotency-schema.ts'), 'utf8',
  );
  assert.match(inspector, /BEGIN READ ONLY/);
  assert.match(inspector, /ROLLBACK/);
  assert.match(inspector, /--check-only/);
  assert.match(inspector, /--require-complete/);
  assert.match(inspector, /normalizeDirectDatabaseUrl/);
  assert.match(inspector, /createDatabasePoolConfig/);
  assert.doesNotMatch(inspector, /(?:INSERT INTO|DELETE FROM|ALTER TABLE|CREATE TABLE|DROP TABLE)\s+public\./i);

  const runbook = readFileSync(
    resolve(root, 'docs/operations/call-submission-idempotency-rollout.md'),
    'utf8',
  );
  assert.match(runbook, /inspect-call-idempotency-schema\.ts --check-only/);
  assert.match(runbook, /No existe un comando de aplicación autorizado/);
});

test('roleplay upload reservation DDL remains staged and cannot be auto-deployed', () => {
  const name = 'roleplay-upload-reservations.sql';
  const candidate = resolve(stagedDir, name);
  assert.equal(existsSync(candidate), true, 'Staged upload reservation SQL must exist');
  const sql = readFileSync(candidate, 'utf8');
  assert.match(sql, /STAGED DESIGN ONLY/);
  assert.match(sql, /roleplay_upload_reservations_actor_key/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON TABLE/);

  // Reject accidental Prisma auto-discovery even if a migration is renamed.
  const entries = readdirSync(migrationDir, { recursive: true }).map(String);
  assert.deepEqual(entries.filter(name =>
    /roleplay_upload_reservations|roleplay.upload.reservations/i.test(name)), []);
  for (const relative of entries) {
    if (!relative.endsWith('migration.sql')) continue;
    const deployableSql = readFileSync(resolve(migrationDir, relative), 'utf8');
    assert.doesNotMatch(deployableSql, /roleplay_upload_reservations/i,
      'Proposed reservation table must not be auto-applied by Prisma');
  }

  const deployment = readFileSync(resolve(root, '.github/workflows/deploy.yml'), 'utf8');
  assert.doesNotMatch(deployment,
    /(?:npm run migrate|prisma migrate deploy)[^\n]*roleplay.upload.reservations/i);
});

test('staged Roleplay verifier targets a new disposable CI database only', () => {
  const script = readFileSync(
    resolve(root, 'scripts/verify-roleplay-upload-reservations-migration.ts'),
    'utf8',
  );
  const workflow = readFileSync(resolve(root, '.github/workflows/deploy.yml'), 'utf8');

  // The shared guard is exercised behaviorally by the tests below. Ensure
  // this verifier actually uses its validated config before opening a client.
  assert.match(script, /const target = readRoleplayCreationCiTarget\(process\.env\)/);
  assert.ok(script.indexOf('readRoleplayCreationCiTarget(process.env)') < script.indexOf('new Client(target)'));
  assert.match(script, /const temp = \{ \.\.\.target, database: name \}/);
  assert.match(script, /new Client\(target\)/);
  assert.match(script, /first = new Client\(temp\)/);
  assert.match(script, /second = new Client\(temp\)/);
  assert.match(script, /created = true;\s+first = new Client\(temp\)/);
  assert.doesNotMatch(script, /connectionString:|new URL\(|process\.env\.DATABASE_URL/);
  assert.ok(script.includes("randomBytes(6)"));
  assert.ok(script.includes('CREATE DATABASE'));
  assert.ok(script.includes('DROP DATABASE'));
  assert.ok(script.includes('Promise.allSettled'));
  assert.ok(script.includes("['23514']"));
  assert.ok(script.includes("await first.query('ROLLBACK')"));
  assert.doesNotMatch(script, /(?:migrate deploy|apply_migration|DIRECT_URL|supabaseAdmin)/i);

  assert.match(workflow, /Verify staged Roleplay upload reservations \(isolated PostgreSQL only\)/);
  assert.match(workflow, /npx tsx scripts\/verify-roleplay-upload-reservations-migration\.ts/);
  assert.doesNotMatch(workflow,
    /(?:npm run migrate|prisma migrate deploy)[^\n]*roleplay-upload-reservations/i);
});


test('historical roleplay creation ledger stays immutable and hardening stays staged', () => {
  const historicalPath = '20261121210000_roleplay_creation_idempotency_ledger/migration.sql';
  const historical = readFileSync(resolve(migrationDir, historicalPath), 'utf8');
  assert.match(historical, /roleplay_creation_requests_actor_key UNIQUE/);
  assert.match(historical, /ENABLE ROW LEVEL SECURITY/);
  assert.match(historical, /REVOKE ALL ON TABLE/);
  const staged = readFileSync(resolve(stagedDir, 'roleplay-creation-requests.sql'), 'utf8');
  assert.match(staged, /STAGED DESIGN ONLY/);
  assert.match(staged, /DROP CONSTRAINT roleplay_creation_requests_result_check/);
  assert.match(staged, /created_count IS NOT NULL AND created_count BETWEEN 1 AND 1000/);
  assert.doesNotMatch(staged, /CREATE TABLE/i);
  for (const relative of readdirSync(migrationDir, { recursive: true }).map(String)) {
    if (!relative.endsWith('migration.sql') || relative.replaceAll('\\', '/') === historicalPath) continue;
    assert.doesNotMatch(readFileSync(resolve(migrationDir, relative), 'utf8'), /roleplay_creation_requests/i);
  }
  const verifier = readFileSync(resolve(root, 'scripts/verify-roleplay-creation-ledger-postgres.ts'), 'utf8');
  assert.match(verifier, /readRoleplayCreationCiTarget\(process.env\)/);
  assert.ok(verifier.indexOf('readRoleplayCreationCiTarget(process.env)') < verifier.indexOf('new Client(target)'));
  assert.match(verifier, /randomBytes\(6\)/);
  assert.match(verifier, /CREATE DATABASE/);
  assert.match(verifier, /DROP DATABASE/);
  assert.match(verifier, /Promise\.allSettled/);
  assert.match(verifier, /ROLLBACK/);
  assert.ok(verifier.includes('prisma/migrations/' + historicalPath));
  assert.ok(verifier.includes('docs/operations/staged-sql/roleplay-creation-requests.sql'));
  assert.ok(verifier.indexOf('await first.query(historical)') < verifier.indexOf('await first.query(sql)'));
  const workflow = readFileSync(resolve(root, '.github/workflows/deploy.yml'), 'utf8');
  assert.match(workflow, /Verify staged Roleplay creation ledger \(isolated PostgreSQL only\)/);
  assert.match(workflow, /npx tsx scripts\/verify-roleplay-creation-ledger-postgres\.ts/);
  assert.doesNotMatch(workflow, /(?:npm run migrate|prisma migrate deploy)[^\n]*roleplay.creation.requests/i);
});


test('creation ledger operator inspection is read-only and never runs in production deployment', () => {
  const inspector = readFileSync(resolve(root, 'scripts/inspect-roleplay-creation-ledger.ts'), 'utf8');
  const catalog = readFileSync(resolve(root, 'src/lib/roleplay/creation-ledger-catalog.ts'), 'utf8');
  assert.match(inspector, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/);
  assert.match(inspector, /ROLLBACK/);
  assert.match(inspector, /--check-only/);
  assert.match(inspector, /--require-hardened/);
  assert.match(inspector, /--config-only/);
  assert.ok(inspector.indexOf("if (args[0] === '--config-only')") < inspector.indexOf('const direct = normalizeDirectDatabaseUrl('));
  assert.match(inspector, /readCreationPilotConfig\(process.env\)/);
  assert.match(inspector, /normalizeDirectDatabaseUrl/);
  assert.match(inspector, /createDatabasePoolConfig/);
  for (const script of [inspector, catalog]) {
    assert.doesNotMatch(script, /(?:INSERT INTO|DELETE FROM|UPDATE public\.|ALTER TABLE|CREATE TABLE|DROP TABLE)\s*public\./i);
    assert.doesNotMatch(script, /FROM\s+public\.roleplay_creation_requests\b/i);
  }
  const workflow = readFileSync(resolve(root, '.github/workflows/deploy.yml'), 'utf8');
  assert.doesNotMatch(workflow, /inspect-roleplay-creation-ledger\.ts/);
});


test('real Prisma creation lifecycle uses only the guarded disposable database', () => {
  const verifier = readFileSync(resolve(root, 'scripts/verify-roleplay-creation-ledger-postgres.ts'), 'utf8');
  const lifecycle = readFileSync(resolve(root, 'scripts/roleplay-creation-prisma-pilot.ts'), 'utf8');
  assert.match(verifier, /new PrismaPg\(\{ \.\.\.isolatedTarget, max: 2 \}\)/);
  assert.ok(verifier.indexOf('const isolatedTarget = { ...target, database: name }') < verifier.indexOf('new PrismaPg('));
  assert.doesNotMatch(verifier, /connectionString:/);
  assert.ok(verifier.indexOf('created = true') < verifier.indexOf('new PrismaPg('));
  assert.match(verifier, /verifyPrismaCreationLifecycle\(prismaFirst, prismaSecond\)/);
  assert.ok(verifier.indexOf('client.$disconnect()') < verifier.indexOf('DROP DATABASE'));
  assert.match(lifecycle, /completeRoleplayCreationInTransaction\(tx,/);
  assert.match(lifecycle, /Promise\.allSettled/);
  assert.match(lifecycle, /recoverSingleRoleplayCreation/);
  assert.doesNotMatch(lifecycle, /process\.env|new PrismaClient|@\/lib\/prisma|supabaseAdmin|createClient\(/);
});


test('creation CI target accepts only explicit loopback and allowed parameters', () => {
  for (const host of ['localhost', '127.0.0.1']) {
    const target = readRoleplayCreationCiTarget({
      CI: 'true', DATABASE_URL: 'postgresql://postgres:synthetic%40password@' + host + ':5432/interpreters_e2e?schema=public&sslmode=disable',
    });
    assert.deepEqual(target, {
      host: '127.0.0.1', port: 5432, user: 'postgres', password: 'synthetic@password',
      database: 'interpreters_e2e', ssl: false,
      connectionTimeoutMillis: 5000, statement_timeout: 15000, query_timeout: 20000,
    });
  }
  const alternatePort = readRoleplayCreationCiTarget({
    CI: 'true', CI_DISPOSABLE_PG_PORT: '55435',
    DATABASE_URL: 'postgresql://postgres:synthetic%40password@127.0.0.1:55435/interpreters_e2e?schema=public&sslmode=disable',
  });
  assert.equal(alternatePort.port, 55435);
  assert.equal(alternatePort.host, '127.0.0.1');
  const namedDisposable = readRoleplayCreationCiTarget({
    CI: 'true', CI_DISPOSABLE_PG_PORT: '55435',
    CI_DISPOSABLE_PG_DATABASE: 'interpreters_e2e_local_abcdef012345',
    DATABASE_URL: 'postgresql://postgres:synthetic%40password@127.0.0.1:55435/interpreters_e2e_local_abcdef012345',
  });
  assert.equal(namedDisposable.database, 'interpreters_e2e_local_abcdef012345');
});

test('creation CI target rejects overrides, duplicate parameters and non-CI execution', () => {
  const base = 'postgresql://postgres:synthetic@localhost:5432/interpreters_e2e';
  for (const suffix of [
    '?host=remote.invalid', '?hostaddr=192.0.2.1', '?port=6543', '?dbname=production',
    '?database=production', '?user=other', '?password=other', '?options=override',
    '?sslmode=require', '?sslmode=disable&sslmode=disable', '?schema=other',
    '?schema=public&schema=public', '?statement_timeout=0', '?%68ost=remote.invalid',
    '?sslrootcert=other', '?application_name=other', '#fragment',
  ]) {
    assert.throws(() => readRoleplayCreationCiTarget({ CI: 'true', DATABASE_URL: base + suffix }),
      { message: 'Non-isolated PostgreSQL target rejected.' });
  }
  for (const url of [
    base.replace('localhost', 'remote.invalid'), base.replace('5432', '6543'),
    base.replace('interpreters_e2e', 'production'), base.replace('postgres:synthetic', 'other:synthetic'),
    base.replace(':synthetic@', '@'), base.replace('synthetic', '%00'), 'invalid',
  ]) {
    assert.throws(() => readRoleplayCreationCiTarget({ CI: 'true', DATABASE_URL: url }),
      { message: 'Non-isolated PostgreSQL target rejected.' });
  }
  for (const env of [{ DATABASE_URL: base }, { CI: 'false', DATABASE_URL: base }, { CI: 'true', NODE_ENV: 'production', DATABASE_URL: base }]) {
    assert.throws(() => readRoleplayCreationCiTarget(env), { message: 'Disposable PostgreSQL CI required.' });
  }
  for (const port of ['0', '5432x', '1023', '65536', '-1', '1.5']) {
    assert.throws(() => readRoleplayCreationCiTarget({
      CI: 'true', CI_DISPOSABLE_PG_PORT: port, DATABASE_URL: base,
    }), { message: 'Non-isolated PostgreSQL target rejected.' });
  }
  assert.throws(() => readRoleplayCreationCiTarget({
    CI: 'true', CI_DISPOSABLE_PG_PORT: '55435', DATABASE_URL: base,
  }), { message: 'Non-isolated PostgreSQL target rejected.' });
  for (const database of ['production', 'interpreters_e2e_local_other', 'interpreters_e2e_local_abcdef01234']) {
    assert.throws(() => readRoleplayCreationCiTarget({
      CI: 'true', CI_DISPOSABLE_PG_DATABASE: database,
      DATABASE_URL: `postgresql://postgres:synthetic@localhost:5432/${database}`,
    }), { message: 'Non-isolated PostgreSQL target rejected.' });
  }
});
