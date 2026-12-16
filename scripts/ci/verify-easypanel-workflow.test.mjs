import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const workflow = readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8');

function jobBody(job) {
  const lines = workflow.split('\n');
  const start = lines.findIndex(line => line === `  ${job}:`);
  assert.notEqual(start, -1, `Missing workflow job ${job}`);
  const rest = lines.slice(start + 1);
  const nextJob = rest.findIndex(line => /^  [a-z][a-z0-9-]*:$/.test(line));
  return (nextJob === -1 ? rest : rest.slice(0, nextJob)).join('\n');
}

test('a frontend runtime SHA mismatch cannot suppress the backend webhook job', () => {
  const frontend = jobBody('deploy-interpreters');
  const backend = jobBody('deploy-interpreters-api');
  const verifier = jobBody('verify-easypanel-frontend');
  assert.match(frontend, /Call Easypanel Webhook — interpreters/);
  assert.doesNotMatch(frontend, /verify-easypanel-version\.mjs|EASYPANEL_RELEASE_VERIFY_URL/);
  assert.match(backend, /needs: \[validate, deploy-interpreters\]/);
  assert.match(backend, /Call Easypanel Webhook — interpreters-api/);
  assert.match(verifier, /needs: \[validate, deploy-interpreters, deploy-interpreters-api, deploy-roleplay-audio-worker\]/);
  assert.match(verifier, /needs\.deploy-roleplay-audio-worker\.result == 'skipped'/);
  assert.match(verifier, /needs\.deploy-roleplay-audio-worker\.result == 'success'/);
  assert.match(verifier, /!cancelled\(\)/);
});

test('runtime verification is still fail-closed after the backend request', () => {
  const verifier = jobBody('verify-easypanel-frontend');
  assert.match(verifier, /name: Verify live Easypanel frontend SHA \(opt-in\)/);
  assert.match(verifier, /Check main HEAD before live version verification/);
  assert.match(verifier, /if: steps\.verify_head\.outputs\.current == 'true'/);
  assert.match(verifier, /node scripts\/ci\/verify-easypanel-version\.mjs/);
  assert.doesNotMatch(verifier, /continue-on-error: true/);
  assert.match(workflow, /node --test scripts\/ci\/verify-easypanel-version\.test\.mjs scripts\/ci\/verify-easypanel-workflow\.test\.mjs/);
});

test('manual runtime SHA attestation cannot trigger writes or deployments', () => {
  const manual = readFileSync(
    new URL('../../.github/workflows/verify-easypanel-runtime.yml', import.meta.url),
    'utf8',
  );
  assert.match(manual, /workflow_dispatch:/);
  assert.match(manual, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(manual, /environment: production/);
  assert.match(manual, /EASYPANEL_RELEASE_VERIFY_URL: \$\{\{ vars\.EASYPANEL_RELEASE_VERIFY_URL \}\}/);
  assert.match(manual, /EXPECTED_GIT_SHA: \$\{\{ inputs\.expected_sha \|\| github\.sha \}\}/);
  assert.match(manual, /EASYPANEL_VERIFY_ATTEMPTS: '1'/);
  assert.match(manual, /node scripts\/ci\/verify-easypanel-version\.mjs/);
  assert.doesNotMatch(manual, /curl .*\-X POST|\.auth\.admin\.|DIRECT_URL:|EASYPANEL_WEBHOOK_/);
});

test('all Easypanel deployment webhooks use a bounded single POST attempt', () => {
  // POST webhooks have no idempotency key. An unanswered request may already
  // have triggered a deployment, so retries can produce duplicate releases.
  for (const job of ['deploy-interpreters', 'deploy-roleplay-audio-worker', 'deploy-interpreters-api']) {
    const source = jobBody(job);
    assert.match(source, /--connect-timeout 15 --max-time 120 --retry 0 -X POST/);
    assert.doesNotMatch(source, /--retry-all-errors|--retry [1-9]/);
    assert.match(source, /Easypanel webhook response unconfirmed/);
    assert.match(source, /Inspect Easypanel deployment history and runtime SHA before another request/);
    // Numeric-only curl write-out: no URL, response body or provider error.
    assert.match(source, /%\{http_code\};%\{time_namelookup\};%\{time_connect\};%\{time_appconnect\};%\{time_starttransfer\};%\{time_total\}/);
    assert.match(source, /CURL_EXIT=\$\?/);
    assert.match(source, /curl_exit=\$CURL_EXIT/);
    assert.match(source, /GITHUB_STEP_SUMMARY/);
    assert.match(source, /HTTP_CODE DNS_SECONDS TCP_SECONDS TLS_SECONDS FIRST_BYTE_SECONDS TOTAL_SECONDS/);
    assert.equal((source.match(/curl -s -o \/dev\/null/g) || []).length, 1,
      `Only one webhook curl POST is allowed in ${job}`);
    assert.doesNotMatch(source, /curl -v|curl -S|--trace|--include|--location/);
    assert.doesNotMatch(source, /echo.*\$WEBHOOK_URL|::debug.*\$WEBHOOK_URL/);
  }
});


test('Express backend Docker healthcheck uses process liveness, not database readiness', () => {
  const docker = readFileSync(new URL('../../Dockerfile.api', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../../interpreters-api/src/app.ts', import.meta.url), 'utf8');
  const probe = docker.match(/HEALTHCHECK[^\n]*\\\n\s*CMD[^\n]*/);
  assert.ok(probe, 'Backend Dockerfile must have a defined HEALTHCHECK');
  assert.match(probe[0], /localhost:\$\{PORT:-3000\}\/health/);
  assert.doesNotMatch(probe[0], /\/ready/);
  assert.match(app, /app\.get\('\/health'/);
  assert.match(app, /app\.get\('\/ready'/);
});


test('the checked-in Dockerfiles and runbooks keep Next.js and Express build targets separate', () => {
  const frontend = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
  const backend = readFileSync(new URL('../../Dockerfile.api', import.meta.url), 'utf8');
  const rootReadme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const easypanelReadme = readFileSync(new URL('../../easypanel/README.md', import.meta.url), 'utf8');

  // A wrong backend build target previously compiled the heavy Next.js
  // frontend on the tiny Easypanel VPS. Verify actual image entrypoints,
  // rather than trusting service labels or prose alone.
  assert.match(frontend, /^CMD \["node", "server\.js"\]$/m);
  assert.match(backend, /^COPY interpreters-api\/src \.\/src$/m);
  assert.match(backend, /^CMD \["node", "dist\/server\.js"\]$/m);
  assert.match(backend, /^EXPOSE 3000$/m);
  assert.doesNotMatch(backend, /next build|\.next\/standalone/);

  // The same root context is essential: the API Dockerfile also copies the
  // repository-root prisma/ schema. This does NOT validate the remote
  // Easypanel service setting; that still requires runtime attestation.
  assert.match(backend, /^COPY prisma \.\/prisma$/m);
  assert.match(easypanelReadme, /for \`interpreters-api\` use root \`Dockerfile\.api\` with context \`.\`/);
  assert.match(rootReadme, /\`Dockerfile\.api\` \(Express API\)/);
  assert.match(rootReadme, /build contexts must be the repository root/);
});

test('manual API verification selects its own URL without frontend fallback', () => {
  const manual = readFileSync(new URL('../../.github/workflows/verify-easypanel-runtime.yml', import.meta.url), 'utf8');
  assert.match(manual, /component:\s*\n\s*description:/);
  assert.match(manual, /EASYPANEL_API_RELEASE_VERIFY_URL: \$\{\{ vars\.EASYPANEL_API_RELEASE_VERIFY_URL \}\}/);
  assert.match(manual, /EASYPANEL_VERIFY_COMPONENT: \$\{\{ inputs\.component \}\}/);
  assert.match(manual, /api\) export EASYPANEL_RELEASE_VERIFY_URL="\$EASYPANEL_API_RELEASE_VERIFY_URL"/);
  assert.match(manual, /EASYPANEL_VERIFY_ATTEMPTS: '1'/);
  assert.doesNotMatch(manual, /^  (push|pull_request|schedule):/m);
});

test('isolated runtime uses the same pinned PostgreSQL image as the CI service', () => {
  const image = jobBody('validate').match(/^\s*image: (public\.ecr\.aws\/docker\/library\/postgres@sha256:[a-f0-9]{64})$/m);
  assert.ok(image, 'CI PostgreSQL service must use an exact ECR digest');
  const runtime = readFileSync(new URL('./verify-api-runtime-isolated.sh', import.meta.url), 'utf8');
  assert.ok(runtime.includes("pg_ref='" + image[1] + "'"));
  assert.ok(runtime.includes("pg_image=\"$(docker_local image inspect --format '{{.Id}}' \"$pg_ref\")\""));
  assert.ok(runtime.includes("docker_local inspect --type container --format '{{.Image}}' \"$source_id\""));
  assert.match(runtime, /--pull=never --network none/);
  assert.doesNotMatch(runtime, /image inspect[^\n]* postgres:16\b/);
});

test('isolated worker rehearsal uses the same pinned PostgreSQL image as the CI service', () => {
  const image = jobBody('validate').match(/^\s*image: (public\.ecr\.aws\/docker\/library\/postgres@sha256:[a-f0-9]{64})$/m);
  assert.ok(image, 'CI PostgreSQL service must use an exact ECR digest');
  const runtime = readFileSync(new URL('./verify-worker-runtime-isolated.sh', import.meta.url), 'utf8');
  assert.ok(runtime.includes("pg_ref='" + image[1] + "'"));
  assert.ok(runtime.includes("pg_image=\"$(docker_local image inspect --format '{{.Id}}' \"$pg_ref\")\""));
  assert.match(runtime, /--pull=never --network none/);
  assert.doesNotMatch(runtime, /image inspect[^\n]* postgres:16\b/);
});
