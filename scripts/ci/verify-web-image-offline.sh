#!/usr/bin/env bash
# Inspect an already-built web image without starting the application.
set -euo pipefail
if [[ "$#" -ne 3 || ! "$1" =~ ^(frontend|api)$ || ! "$2" =~ ^[a-z0-9][a-z0-9._/:-]{0,255}$ || ! "$3" =~ ^[a-fA-F0-9]{40}$ ]]; then
  echo "::error::Invalid web image verification arguments."
  exit 78
fi
if ! docker run --rm --pull=never --network none --read-only \
  -e GIT_SHA=0000000000000000000000000000000000000000 \
  -e DATABASE_URL= -e NEXT_PUBLIC_SUPABASE_URL= -e SUPABASE_SERVICE_ROLE_KEY= \
  -e JWT_SECRET= -e EXPECTED_BUILD_SHA="${3,,}" \
  --entrypoint node "$2" /opt/interpreters-image-identity.mjs verify "$1" >/dev/null 2>&1; then
  echo "::error::Offline web image identity not confirmed."
  exit 78
fi
echo "Offline web image identity confirmed for expected build SHA."
