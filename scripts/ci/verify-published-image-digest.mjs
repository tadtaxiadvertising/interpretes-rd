import { readFileSync, writeFileSync, lstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Bind the registry target to the exact selected component and GitHub attempt.
// A syntactically valid tag and matching digest alone are not sufficient.
export function verifyPublicationImageIdentity(image, env = process.env) {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_RUN_ID: run,
    GITHUB_RUN_ATTEMPT: attempt, COMPONENT: component } = env;
  if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
      env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main' ||
      typeof repo !== 'string' || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo) ||
      typeof sha !== 'string' || !/^[a-fA-F0-9]{40}$/.test(sha) ||
      typeof run !== 'string' || !/^[1-9][0-9]*$/.test(run) ||
      typeof attempt !== 'string' || !/^[1-9][0-9]*$/.test(attempt) ||
      !['frontend', 'api', 'worker'].includes(component)) {
    throw new Error('INVALID_PUBLICATION_CONTEXT');
  }
  const expected = 'ghcr.io/' + repo.toLowerCase() + '-' + component +
    ':sha-' + sha.toLowerCase() + '-run-' + run + '-attempt-' + attempt;
  if (image !== expected) throw new Error('PUBLICATION_IMAGE_MISMATCH');
  return expected;
}

export function verifiedImageReference(image, pushOutput, remoteDigest) {
  const match = /^((?:ghcr\.io\/)[a-z0-9_.-]+\/[a-z0-9_.-]+):(sha-[a-f0-9]{40}-run-[1-9][0-9]*-attempt-[1-9][0-9]*)$/.exec(image);
  if (!match || !/^sha256:[a-f0-9]{64}$/.test(remoteDigest)) throw new Error('INVALID_IMAGE_EVIDENCE');
  const prefix = match[2] + ': digest: ';
  const lines = pushOutput.split(/\r?\n/).filter(line => line.startsWith(prefix));
  const result = lines.length === 1 && /^sha256:[a-f0-9]{64} size: [1-9][0-9]*$/.test(lines[0].slice(prefix.length))
    ? lines[0].slice(prefix.length).split(' ')[0] : null;
  if (!result || result !== remoteDigest) throw new Error('DIGEST_NOT_CONFIRMED');
  return match[1] + '@' + result;
}

// The receipt is derived only from the same validated publication context
// and two matching registry observations. It is not signed or a deploy permit.
export function createPublicationReceipt(image, pushOutput, remoteDigest, env = process.env) {
  const tag = verifyPublicationImageIdentity(image, env);
  const reference = verifiedImageReference(tag, pushOutput, remoteDigest);
  return Object.freeze({
    schemaVersion: 1,
    evidence: 'MATCHING_PUSH_AND_REGISTRY_DIGEST',
    repository: env.GITHUB_REPOSITORY.toLowerCase(),
    component: env.COMPONENT,
    buildId: env.GITHUB_SHA.toLowerCase(),
    runId: env.GITHUB_RUN_ID,
    runAttempt: env.GITHUB_RUN_ATTEMPT,
    tag,
    digest: remoteDigest,
    reference,
    deploymentAuthorized: false,
    rollbackAuthorized: false,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 2 && args[0] === '--check-image') {
      verifyPublicationImageIdentity(args[1]);
    } else {
      const receiptMode = args.length === 5 && args[0] === '--receipt';
      if (!receiptMode && args.length !== 3) throw new Error('INVALID_PUBLICATION_ARGUMENTS');
      const [image, log, remoteDigest, output] = receiptMode ? args.slice(1) : args;
      verifyPublicationImageIdentity(image);
      const info = lstatSync(log);
      if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('INVALID_PUSH_RECEIPT');
      const receipt = createPublicationReceipt(image, readFileSync(log, 'utf8'), remoteDigest);
      if (receiptMode) {
        writeFileSync(output, JSON.stringify(receipt, null, 2) + String.fromCharCode(10), { flag: 'wx', mode: 0o600 });
      }
      console.log(receipt.reference);
    }
  } catch {
    console.error('::error::Registry publication identity or digest not confirmed. Do not retry without inspecting the existing registry entry; no deployment was attempted.');
    process.exitCode = 78;
  }
}
