import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const gitleaks = process.env.GITLEAKS_BIN || 'gitleaks';
const config = resolve('.gitleaks.toml');
const syntheticEntropy = Array.from({ length: 40 }, (_, index) => String.fromCharCode(65 + ((index * 17 + 3) % 26))).join('');
const supabaseFixture = ['sb', 'secret', syntheticEntropy].join('_');
const githubFixture = ['ghp', syntheticEntropy].join('_');

function scan(input) {
  return spawnSync(gitleaks, ['stdin', '--config', config, '--redact=100', '--no-banner', '--exit-code', '1'], {
    encoding: 'utf8', input, maxBuffer: 1024 * 1024, windowsHide: true,
  });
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
process.stdout.write('Gitleaks self-test passed. Synthetic findings were detected and redacted.\n');
