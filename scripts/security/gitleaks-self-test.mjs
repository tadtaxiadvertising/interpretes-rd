import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const gitleaks = process.env.GITLEAKS_BIN || 'gitleaks';
const config = resolve('.gitleaks.toml');
const historicalIgnore = resolve('.gitleaksignore');
const quickLogFixturePath = 'src/lib/isolated-quick-log-writer.test.ts';
const reviewedFingerprints = [
  '68ba07d267e53e1a138aa1b8eb279c9819cafcc4:src/lib/isolated-quick-log-writer.test.ts:generic-api-key:15',
  '2334e6b49097ae0fba05d9531d28bed2c41ef1c5:src/lib/isolated-quick-log-writer.test.ts:generic-api-key:145',
].sort();
const actualFingerprints = readFileSync(historicalIgnore, 'utf8').split(/\r?\n/)
  .map(line => line.trim()).filter(line => line && !line.startsWith('#')).sort();
if (JSON.stringify(actualFingerprints) !== JSON.stringify(reviewedFingerprints)) {
  process.stderr.write('Unexpected change to reviewed historical fingerprint exceptions.\n');
  process.exit(1);
}
const quickLogFixture = readFileSync(resolve(quickLogFixturePath), 'utf8')
  .split(/\r?\n/).find(line => /^const key = '[a-f0-9-]{36}';$/.test(line));
if (!quickLogFixture) throw new Error('Quick Log synthetic UUID fixture missing.');
const syntheticEntropy = Array.from({ length: 40 }, (_, index) => String.fromCharCode(65 + ((index * 17 + 3) % 26))).join('');
const supabaseFixture = ['sb', 'secret', syntheticEntropy].join('_');
const githubFixture = ['ghp', syntheticEntropy].join('_');

function scan(input) {
  return spawnSync(gitleaks, ['stdin', '--config', config, '--redact=100', '--no-banner', '--exit-code', '1'], {
    encoding: 'utf8', input, maxBuffer: 1024 * 1024, windowsHide: true,
  });
}

const configText = readFileSync(config, 'utf8');
const allowlistBlocks = configText.split('[[rules.allowlists]]').slice(1);
const exactHistoricalPlaceholder = [
  'regexes = [\'\'\'sb\\x5fsecret\\x5fsynthetic-placeholder\'\'\']',
  'paths = [\'\'\'(^|/)\\.env\\.example$\'\'\']',
  'commits = ["4221718203970b2662b36c6e302e15dc6fc33ded"]',
];
if (allowlistBlocks.length !== 1 || exactHistoricalPlaceholder.some(value => !allowlistBlocks[0].includes(value))) {
  process.stderr.write('Gitleaks historical allowlist changed beyond its single reviewed placeholder.\n');
  process.exit(1);
}

for (const [label, fixture] of [['Supabase server secret', supabaseFixture], ['GitHub token', githubFixture]]) {
  const result = scan(`SYNTHETIC_SECRET=${fixture}\n`);
  if (result.error || result.status !== 1) {
    process.stderr.write(`Gitleaks failed to detect the synthetic ${label} fixture.\n`);
    process.exit(1);
  }
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  if (output.includes(fixture)) {
    process.stderr.write('Gitleaks self-test output was not redacted.\n');
    process.exit(1);
  }
}

const clean = scan('Synthetic test prose contains no credential.\n');
if (clean.error || clean.status !== 0) {
  process.stderr.write('Gitleaks reported a finding for clean synthetic text.\n');
  process.exit(1);
}

const historyRoot = mkdtempSync(join(tmpdir(), 'gitleaks-multi-commit-'));
try {
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: historyRoot, encoding: 'utf8', windowsHide: true });
    if (result.status !== 0) throw new Error('Synthetic Git history fixture failed.');
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'user.name', 'Gitleaks synthetic fixture');
  git('config', 'user.email', 'gitleaks-fixture@example.test');
  writeFileSync(join(historyRoot, 'base.txt'), 'clean synthetic baseline\n');
  git('add', 'base.txt');
  git('commit', '-qm', 'synthetic clean baseline');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(historyRoot, 'introduced.txt'), `credential=${supabaseFixture}\n`);
  git('add', 'introduced.txt');
  git('commit', '-qm', 'first introduced change');
  writeFileSync(join(historyRoot, 'follow-up.txt'), 'second clean change\n');
  git('add', 'follow-up.txt');
  git('commit', '-qm', 'second introduced change');
  const head = git('rev-parse', 'HEAD');
  // Exercise the real range wrapper, including its metadata-only diagnostic.
  copyFileSync(config, join(historyRoot, '.gitleaks.toml'));
  copyFileSync(historicalIgnore, join(historyRoot, '.gitleaksignore'));
  const historyScan = spawnSync(process.execPath, [
    resolve('scripts/security/scan-secrets.mjs'), 'range', `${base}..${head}`,
  ], { cwd: historyRoot, encoding: 'utf8', maxBuffer: 1024 * 1024, windowsHide: true });
  const output = `${historyScan.stdout || ''}${historyScan.stderr || ''}`;
  const introduced = git('rev-parse', 'HEAD^');
  const expectedMetadata = JSON.stringify({ rule: 'supabase-secret-api-key', file: 'introduced.txt', commit: introduced, line: 1 });
  if (historyScan.error || historyScan.status !== 1 || output.includes(supabaseFixture) ||
      !output.includes('Secret finding metadata: ' + expectedMetadata)) {
    process.stderr.write('Gitleaks did not safely detect and redact a key introduced across a multi-commit range.\n');
    process.exitCode = 1;
  }

  // Reuse the exact synthetic UUID at the historical path and line, but in
  // a new commit: the old fingerprint must not hide a new matching finding.
  const fixtureFile = join(historyRoot, quickLogFixturePath);
  mkdirSync(dirname(fixtureFile), { recursive: true });
  writeFileSync(fixtureFile, '\n'.repeat(14) + quickLogFixture + '\n');
  git('add', quickLogFixturePath);
  git('commit', '-qm', 'synthetic new UUID finding');
  const newFixtureCommit = git('rev-parse', 'HEAD');
  const fixtureScan = spawnSync(process.execPath, [
    resolve('scripts/security/scan-secrets.mjs'), 'range', `${head}..${newFixtureCommit}`,
  ], { cwd: historyRoot, encoding: 'utf8', maxBuffer: 1024 * 1024, windowsHide: true });
  const fixtureOutput = `${fixtureScan.stdout || ''}${fixtureScan.stderr || ''}`;
  const expectedFixture = JSON.stringify({ rule: 'generic-api-key', file: quickLogFixturePath, commit: newFixtureCommit, line: 15 });
  const fixtureValue = quickLogFixture.split("'")[1];
  if (fixtureScan.error || fixtureScan.status !== 1 || fixtureOutput.includes(fixtureValue) ||
      !fixtureOutput.includes('Secret finding metadata: ' + expectedFixture)) {
    process.stderr.write('Historical UUID fingerprint exceptions failed the new-commit negative control.\n');
    process.exitCode = 1;
  }
} finally {
  rmSync(historyRoot, { recursive: true, force: true });
}

if (process.exitCode) process.exit(process.exitCode);
process.stdout.write('Gitleaks self-test passed. Synthetic findings were detected and redacted.\n');
