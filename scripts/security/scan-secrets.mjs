import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const mode = process.argv[2];
const rootResult = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
if (rootResult.status !== 0 || !rootResult.stdout.trim()) {
  process.stderr.write('Secret scan could not locate the Git worktree.\n');
  process.exit(2);
}
const root = rootResult.stdout.trim();
const binary = process.env.GITLEAKS_BIN || 'gitleaks';
const common = ['--config', resolve(root, '.gitleaks.toml'), '--redact=100', '--no-banner', '--exit-code', '1'];

function printFindingMetadata(reportPath) {
  try {
    const findings = JSON.parse(readFileSync(reportPath, 'utf8'));
    if (!Array.isArray(findings) || findings.length === 0) throw new Error();
    for (const finding of findings) {
      // Never print the raw report, Secret, Match, Line, author or message.
      const { RuleID, File, Commit, StartLine } = finding;
      if (typeof RuleID !== 'string' || !/^[a-z0-9_-]{1,100}$/i.test(RuleID) ||
          typeof File !== 'string' || !/^[a-zA-Z0-9_./ -]{1,300}$/.test(File) ||
          typeof Commit !== 'string' || !/^[a-f0-9]{40}$/i.test(Commit) ||
          !Number.isSafeInteger(StartLine) || StartLine < 1) {
        process.stderr.write('Secret finding metadata unavailable for one finding.\n');
        continue;
      }
      process.stderr.write('Secret finding metadata: ' + JSON.stringify({ rule: RuleID, file: File, commit: Commit, line: StartLine }) + '\n');
    }
  } catch {
    process.stderr.write('Secret finding metadata unavailable; scan remains blocked.\n');
  }
}

function runGitleaks(args, input, reportPath) {
  const reportArgs = reportPath ? ['--report-format', 'json', '--report-path', reportPath] : [];
  const result = spawnSync(binary, [...args, ...common, ...reportArgs], {
    cwd: root,
    encoding: 'utf8',
    input,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) {
    process.stderr.write('Gitleaks is unavailable. Install the pinned version described in docs/security/secret-scanning.md.\n');
    process.exitCode = 127;
    return;
  }
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    if (reportPath) printFindingMetadata(reportPath);
  } else process.stdout.write('Secret scan passed.\n');
}

if (mode === 'staged') {
  const diff = spawnSync('git', ['diff', '--cached', '--no-ext-diff', '--unified=0'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  if (diff.status !== 0) {
    process.stderr.write('Secret scan could not read staged changes.\n');
    process.exit(2);
  }
  const addedLines = diff.stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .map((line) => line.slice(1))
    .filter(Boolean);
  if (addedLines.length === 0) {
    process.stdout.write('No staged changes to scan.\n');
    process.exit(0);
  }
  runGitleaks(['stdin'], addedLines.join('\n'));
} else if (mode === 'range') {
  const range = process.argv[3];
  if (!range || !/^[A-Za-z0-9._/-]+\.\.[A-Za-z0-9._/-]+$/.test(range)) {
    process.stderr.write('Usage: node scripts/security/scan-secrets.mjs range <base>..<head>\n');
    process.exit(2);
  }
  const reportDir = mkdtempSync(join(tmpdir(), 'ird-secret-scan-'));
  try {
    runGitleaks(['git', '--log-opts', range, root], undefined, join(reportDir, 'report.json'));
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
} else {
  process.stderr.write('Usage: node scripts/security/scan-secrets.mjs <staged|range> [base..head]\n');
  process.exit(2);
}
