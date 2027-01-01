import { spawnSync } from 'node:child_process';

const current = spawnSync('git', ['config', '--get', 'core.hooksPath'], { encoding: 'utf8' });
const configured = current.status === 0 ? current.stdout.trim() : '';
if (configured && configured !== '.githooks') {
  process.stderr.write('A different core.hooksPath is configured. Resolve that hook setup before installing this one.\n');
  process.exit(2);
}
const result = spawnSync('git', ['config', '--local', 'core.hooksPath', '.githooks'], {
  encoding: 'utf8',
  windowsHide: true,
});
if (result.status !== 0) {
  process.stderr.write('Could not install the repository-local pre-commit hook.\n');
  process.exit(result.status ?? 1);
}
process.stdout.write('Installed .githooks pre-commit. It scans staged changes and fails closed if Gitleaks is missing.\n');
