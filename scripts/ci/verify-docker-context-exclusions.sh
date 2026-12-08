#!/usr/bin/env bash
# Actual Docker ignore matching against synthetic files only. Never build
# the repository itself, fetch a base image, or use a production environment.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted ]]; then
  echo 'Context fixture requires a GitHub-hosted runner.'
  exit 78
fi
for file in Dockerfile.dockerignore Dockerfile.api.dockerignore Dockerfile.worker.dockerignore; do
  if [[ -e "$file" || -L "$file" ]]; then
    echo 'Unexpected Dockerfile-specific ignore override; review policy.'
    exit 78
  fi
done
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/context"
cp .dockerignore "$tmp/context/.dockerignore"
blocked=(
  .env .env.local .env.production .env.staging .env.example
  nested/.env nested/.env.production.local nested/deeper/.env.preview
  fixture.pem nested/fixture.pem fixture.key nested/fixture.key
  fixture.p12 nested/fixture.p12 fixture.pfx nested/fixture.pfx
)
allowed=(package.json package-lock.json src/index.ts
  interpreters-api/src/server.ts prisma/schema.prisma
  certs/prod-ca-2021.crt scripts/ci/assert-build-memory.mjs)
for file in "${blocked[@]}" "${allowed[@]}"; do
  mkdir -p "$tmp/context/$(dirname "$file")"
  printf 'synthetic fixture only\n' > "$tmp/context/$file"
done
# No image pull: scratch and a local exporter exercise COPY context semantics.
for component in Dockerfile Dockerfile.api Dockerfile.worker; do
  printf 'FROM scratch\nCOPY . /fixture/\n' > "$tmp/context/$component"
  docker buildx build --no-cache --network=none --file "$tmp/context/$component" \
    --output "type=local,dest=$tmp/export-$component" "$tmp/context"
  for file in "${blocked[@]}"; do
    if [[ -e "$tmp/export-$component/fixture/$file" ]]; then
      echo 'A synthetic private-file fixture entered the Docker context.'
      exit 1
    fi
  done
  for file in "${allowed[@]}"; do
    if [[ ! -f "$tmp/export-$component/fixture/$file" ]]; then
      echo 'A required public build-file fixture was excluded.'
      exit 1
    fi
  done
done
echo 'Synthetic Docker context exclusions verified for all three Dockerfile names.'
