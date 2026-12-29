import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const mode = process.argv[2];
const rootResult = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
if (rootResult.status !== 0 || !rootResult.stdout.trim()) {
  process.stderr.write('Secret scan could not locate the Git worktree.\n');
  process.exit(2);
}
const root = rootResult.stdout.trim();
const binary = process.env.GITLEAKS_BIN || 'gitleaks';
const common = ['--config', resolve(root, '.gitleaks.toml'), '--redact=100', '--no-banner', '--exit-code', '1'];

function runGitleaks(args, input) {
  const result = spawnSync(binary, [...args, ...common], {
    cwd: root,
    encoding: 'utf8',
    input,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) {
    process.stderr.write('Gitleaks is unavailable. Install the pinned version described in docs/security/secret-scanning.md.\n');
    process.exit(127);
  }
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  else process.stdout.write('Secret scan passed.\n');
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
  runGitleaks(['git', '--log-opts', range, root]);
} else {
  process.stderr.write('Usage: node scripts/security/scan-secrets.mjs <staged|range> [base..head]\n');
  process.exit(2);
}
