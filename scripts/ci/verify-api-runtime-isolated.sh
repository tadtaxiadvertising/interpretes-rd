#!/usr/bin/env bash
# API smoke with a schema-only copy of this job's disposable PostgreSQL.
# Never connect to a host database, copy rows or use host networking.
set -Eeuo pipefail
umask 077
[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "${GITHUB_REPOSITORY:-}" == tadtaxiadvertising/interpretes-rd ]] || exit 78
[[ -z "${DOCKER_HOST:-}${DOCKER_CONTEXT:-}${DOCKER_TLS_VERIFY:-}${DOCKER_CERT_PATH:-}" ]] || exit 78
[[ "${GITHUB_SHA:-}" =~ ^[a-f0-9]{40}$ && "${CI_POSTGRES_SERVICE_ID:-}" =~ ^[a-f0-9]{64}$ ]] || exit 78
docker_local() { docker --host unix:///var/run/docker.sock "$@"; }
source_id="$CI_POSTGRES_SERVICE_ID"
pg_image="$(docker_local image inspect --format '{{.Id}}' postgres:16)"
api_image="$(docker_local image inspect --format '{{.Id}}' interpreters-api:ci)"
[[ "$pg_image" =~ ^sha256:[a-f0-9]{64}$ && "$api_image" =~ ^sha256:[a-f0-9]{64}$ ]] || exit 78
[[ "$(docker_local inspect --type container --format '{{.Image}}' "$source_id")" == "$pg_image" ]]
[[ "$(docker_local inspect --type container --format '{{.State.Running}}' "$source_id")" == true ]]
[[ "$(docker_local image inspect --format '{{len .Config.Volumes}}' "$api_image")" == 0 ]]
bash scripts/ci/verify-web-image-offline.sh api "$api_image" "$GITHUB_SHA"
source_query() {
 docker_local exec "$source_id" psql -X -qAt -v ON_ERROR_STOP=1 -h /var/run/postgresql -U postgres -d interpreters_e2e -c "$1"
}
[[ "$(source_query "SELECT current_database() = 'interpreters_e2e' AND inet_server_addr() IS NULL AND current_setting('server_version_num')::int/10000=16")" == t ]]
nonce="$(od -An -N8 -tx1 /dev/urandom | tr -d '[:space:]')"
[[ "$nonce" =~ ^[a-f0-9]{16}$ ]] || exit 78
pg_name="ci-api-pg-$nonce"
api_name="ci-api-run-$nonce"
tmp="$(mktemp -d)"
pg_created=false
cleanup() {
 local status=$?
 trap - EXIT
 if docker_local inspect --type container "$api_name" >/dev/null 2>&1; then
   docker_local rm -f -v "$api_name" >/dev/null 2>&1 || status=1
 fi
 if [[ "$pg_created" == true ]]; then
   docker_local rm -f -v "$pg_name" >/dev/null 2>&1 || status=1
 fi
 rm -rf -- "$tmp" || status=1
 exit "$status"
}
trap cleanup EXIT
# Schema only, no ownership, ACL or security labels from the source.
# The source is the explicit ephemeral service ID supplied by GitHub Actions.
docker_local exec "$source_id" pg_dump -h /var/run/postgresql -U postgres -d interpreters_e2e \
 --schema-only --no-owner --no-acl --no-security-labels --format=custom > "$tmp/schema.dump"
[[ -s "$tmp/schema.dump" ]]
docker_local run --detach --pull=never --network none --no-healthcheck \
 --name "$pg_name" -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=interpreters_e2e \
 "$pg_image" -c listen_addresses=127.0.0.1 >/dev/null
pg_created=true
[[ "$(docker_local inspect --format '{{.HostConfig.NetworkMode}}' "$pg_name")" == none ]]
ready=false
for _ in $(seq 1 40); do
 if docker_local exec "$pg_name" pg_isready -h 127.0.0.1 -U postgres -d interpreters_e2e >/dev/null 2>&1; then ready=true; break; fi
 sleep 1
done
[[ "$ready" == true ]]
docker_local exec -i "$pg_name" pg_restore --exit-on-error --single-transaction \
 --schema-only --no-owner --no-acl -U postgres -d interpreters_e2e < "$tmp/schema.dump"
query() { docker_local exec "$pg_name" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d interpreters_e2e -c "$1"; }
[[ "$(query "SELECT count(*) FROM public.rbac_users")" == 0 ]]
echo 'CI API runtime: private loopback database restored from schema-only CI archive.'
timeout --kill-after=5s 120s docker --host unix:///var/run/docker.sock run --rm --pull=never \
 --name "$api_name" --network "container:$pg_name" --read-only --no-healthcheck \
 --tmpfs /tmp:rw,nosuid,nodev,size=32m,mode=1777 --cap-drop=ALL --security-opt=no-new-privileges \
 --pids-limit=128 --memory=768m --cpus=2 \
 -e CI=true -e API_AUTH_SMOKE=true -e CI_API_PRIVATE_LOOPBACK=true \
 -e EXPECTED_API_BUILD_SHA="$GITHUB_SHA" -e GIT_SHA=0000000000000000000000000000000000000000 \
 -e DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/interpreters_e2e \
 -e JWT_SECRET=synthetic-api-auth-ci-only-not-production-2026 \
 --mount "type=bind,source=$PWD/scripts/ci/verify-api-auth-runtime.mjs,target=/app/verify-api-auth-runtime.mjs,readonly" \
 --mount "type=bind,source=$PWD/src/lib/api-client.ts,target=/app/ci-frontend-api-client.ts,readonly" \
 --entrypoint node "$api_image" --experimental-strip-types /app/verify-api-auth-runtime.mjs
[[ "$(query "SELECT count(*) FROM public.rbac_users")" == 0 ]]
echo 'CI API runtime: authentication, authorization and cleanup verified in private loopback namespace.'
