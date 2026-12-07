// Offline diagnostic summary. This is intentionally not a general-purpose redactor.
import { pathToFileURL } from 'node:url';

export function summarizeBuildLog(raw) {
  // Never emit input-derived strings, matched snippets, paths, or identifiers.
  const contains = (pattern) => pattern.test(raw);
  return {
    schemaVersion: 1,
    rawLogSafeToShare: false,
    possibleCredentialExposure: {
      dockerBuildArguments: contains(/--build-arg\b/i),
      databaseConnection: contains(/\b(?:DATABASE_URL|DIRECT_URL)\s*=|postgres(?:ql)?:\/\//i),
      privateCredentialNames: contains(/\b(?:[A-Z0-9_]*(?:SECRET|PASSWORD|ENCRYPTION_KEY|API_KEY|SERVICE_ROLE_KEY)|password)\s*=/i),
    },
    build: {
      failed: contains(/failed to build|failed to solve|failed to compile|build worker exited with code: [1-9]|process completed with exit code [1-9]/i),
      typescriptBigIntTarget: contains(/BigInt literals are not available when targeting lower than ES2020|error TS2737\b/i),
      nativeSwcWarning: contains(/Attempted to load @next\/swc-/i),
      reactHookWarning: contains(/react-hooks\/exhaustive-deps/i),
      accessibilityWarning: contains(/jsx-a11y\/role-supports-aria-props/i),
      memoryPreflightPassed: contains(/Safe build-host memory preflight passed/i),
    },
  };
}

const MAX_BYTES = 4 * 1024 * 1024;
async function main() {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw new Error('input limit');
    chunks.push(chunk);
  }
  if (!bytes) throw new Error('empty input');
  process.stdout.write(JSON.stringify(summarizeBuildLog(Buffer.concat(chunks).toString('utf8')), null, 2) + '\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write('Build log summary unavailable; no raw log emitted.\n');
    process.exitCode = 1;
  });
}
