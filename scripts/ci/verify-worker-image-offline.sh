#!/usr/bin/env bash
# Verify an already-built worker image. Never pull, start the worker, or deploy.
set -euo pipefail
if [[ "$#" -ne 2 || ! "$1" =~ ^[a-z0-9][a-z0-9._/:-]{0,255}$ || ! "$2" =~ ^[a-fA-F0-9]{40}$ ]]; then
  echo "::error::Invalid worker image verification arguments."
  exit 78
fi
image="$1"
expected_sha="${2,,}"
if ! docker run --rm --pull=never --network none --read-only \
  -e GIT_SHA=0000000000000000000000000000000000000000 \
  -e DATABASE_URL= -e NEXT_PUBLIC_SUPABASE_URL= -e SUPABASE_SERVICE_ROLE_KEY= \
  -e EXPECTED_BUILD_SHA="$expected_sha" --entrypoint node "$image" \
  --input-type=module -e '
    import assert from "node:assert/strict";
    import {execFileSync} from "node:child_process";
    import {statSync} from "node:fs";
    try {
      assert.ok(process.getuid() > 0);
      for (const path of ["/app", "/app/dist", "/app/dist/build-revision.json", "/app/dist/worker-build-identity.mjs", "/app/dist/roleplay-audio-worker.mjs"]) {
        const info = statSync(path);
        assert.equal(info.uid, 0);
        assert.equal(info.mode & 0o022, 0);
      }
      const value = JSON.parse(execFileSync(process.execPath, ["/app/dist/worker-build-identity.mjs"], {encoding:"utf8",timeout:5000}));
      assert.equal(value.component, "worker");
      assert.equal(value.status, "VERIFIED_LOCAL");
      assert.equal(value.buildId, process.env.EXPECTED_BUILD_SHA);
      assert.equal(typeof value.bundleSha256, "string");
      assert.equal(value.bundleSha256.length, 64);
      assert.doesNotMatch(value.bundleSha256, /[^a-f0-9]/);
    } catch {
      process.exitCode = 1;
    }
  ' >/dev/null 2>&1; then
  echo "::error::Offline worker image identity not confirmed."
  exit 78
fi
echo "Offline worker image identity confirmed for expected build SHA."
