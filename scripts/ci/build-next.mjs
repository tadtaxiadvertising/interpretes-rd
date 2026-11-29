import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// A non-secret token for this exact compilation, even if the Git SHA is reused.
// Next inlines NEXT_PUBLIC_* values into both browser and server bundles.
const result = spawnSync(process.execPath, [require.resolve('next/dist/bin/next'), 'build', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, NEXT_PUBLIC_APP_BUILD_TOKEN: randomUUID() },
});
if (result.error) {
  console.error('Unable to launch Next.js build:', result.error.message);
}
process.exitCode = result.status ?? 1;
