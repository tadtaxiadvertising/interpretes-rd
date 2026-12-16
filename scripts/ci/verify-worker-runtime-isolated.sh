#!/usr/bin/env bash
# Fresh hosted CI containers only. No host networking, published ports or volumes.
set -Eeuo pipefail
[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "${GITHUB_REPOSITORY:-}" == tadtaxiadvertising/interpretes-rd ]] || exit 78
[[ -z "${DOCKER_HOST:-}${DOCKER_CONTEXT:-}${DOCKER_TLS_VERIFY:-}${DOCKER_CERT_PATH:-}" ]] || exit 78
[[ "${GITHUB_SHA:-}" =~ ^[a-f0-9]{40}$ ]] || exit 78
docker_local() { docker --host unix:///var/run/docker.sock "$@"; }
migration=prisma/migrations/20261108143000_roleplay_audio_job_queue/migration.sql
[[ "$(sha256sum "$migration" | cut -d ' ' -f 1)" == bbcf521f0cb0dc1d399e9f19793b0c5e812ce06c6f69bfde510e8c89994e6e0a ]] || exit 78
# Match the exact digest pinned by the CI service; no registry fallback.
pg_ref='public.ecr.aws/docker/library/postgres@sha256:a58e0deb74f7f4e9241cabc21dc18b9ba9d1e6d311fe099edbfd52fc8692c811'
pg_image="$(docker_local image inspect --format '{{.Id}}' "$pg_ref")"
worker_image="$(docker_local image inspect --format '{{.Id}}' roleplay-audio-worker:ci)"
[[ "$pg_image" =~ ^sha256:[a-f0-9]{64}$ && "$worker_image" =~ ^sha256:[a-f0-9]{64}$ ]] || exit 78
[[ "$(docker_local image inspect --format '{{len .Config.Volumes}}' "$worker_image")" == 0 ]]
bash scripts/ci/verify-worker-image-offline.sh "$worker_image" "$GITHUB_SHA"
nonce="$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
[[ "$nonce" =~ ^[a-f0-9]{16}$ ]] || exit 78
pg_name="ci-worker-pg-$nonce"
worker_name="ci-worker-run-$nonce"
cleanup() {
 local status=$?
 trap - EXIT
 # Both names are random and created only by this rehearsal.
 docker_local rm -f -v "$worker_name" >/dev/null 2>&1 || true
 docker_local rm -f -v "$pg_name" >/dev/null 2>&1 || status=1
 exit "$status"
}
# Docker postgres image may create an anonymous data volume; -v removes it.
docker_local run --detach --pull=never --network none --no-healthcheck \
 --name "$pg_name" -e POSTGRES_PASSWORD=ci-loopback-only -e POSTGRES_DB=interpreters_e2e \
 "$pg_image" -c listen_addresses=127.0.0.1 >/dev/null
trap cleanup EXIT
[[ "$(docker_local inspect --format '{{.HostConfig.NetworkMode}}' "$pg_name")" == none ]]
ready=false
for _ in $(seq 1 40); do
 if docker_local exec "$pg_name" pg_isready -h 127.0.0.1 -U postgres -d interpreters_e2e >/dev/null 2>&1; then ready=true; break; fi
 sleep 1
done
[[ "$ready" == true ]]
query() { docker_local exec -i "$pg_name" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d interpreters_e2e "$@"; }
[[ "$(query -Atc "SELECT current_setting('server_version_num')::int/10000")" == 16 ]]
query <<'SQL'
CREATE TABLE public.roleplay_sessions(id text PRIMARY KEY);
CREATE TABLE public.roleplay_scenarios(id text PRIMARY KEY);
CREATE TYPE public."AudioStatus" AS ENUM ('UPLOADED','PROCESSING','READY','FAILED');
CREATE TABLE public.roleplay_responses(
 id text PRIMARY KEY, scenario_id text UNIQUE NOT NULL REFERENCES public.roleplay_scenarios(id),
 source_audio_path text, processed_audio_path text,
 audio_status public."AudioStatus" NOT NULL DEFAULT 'UPLOADED', processing_error text
);
CREATE TABLE public.user_profiles(id uuid PRIMARY KEY, role text);
CREATE TABLE public.notifications(
 id text PRIMARY KEY,user_id uuid,title text NOT NULL,message text NOT NULL,
 type text DEFAULT 'info',category text DEFAULT 'system',is_read boolean DEFAULT false,
 link text,created_at timestamptz DEFAULT now()
);
INSERT INTO public.roleplay_sessions VALUES('ci-session');
INSERT INTO public.roleplay_scenarios VALUES('ci-scenario');
INSERT INTO public.roleplay_responses(id,scenario_id,source_audio_path) VALUES('ci-response','ci-scenario','ci/source.webm');
SQL
query --single-transaction -f - < "$migration"
query -c "INSERT INTO public.roleplay_audio_jobs(id,session_id,scenario_id,source_audio_path,updated_at) VALUES('ci-job','ci-session','ci-scenario','ci/source.webm',now())"
echo 'CI worker runtime: disposable PostgreSQL and reviewed queue migration prepared.'
# Share only the network namespace of the network-none PostgreSQL container.
# The worker, fixture server and DB communicate through private loopback.
timeout --kill-after=5s 185s docker --host unix:///var/run/docker.sock run --rm -i --pull=never \
 --name "$worker_name" --network "container:$pg_name" --read-only --no-healthcheck \
 --tmpfs /tmp:rw,nosuid,nodev,size=32m,mode=1777 --cap-drop=ALL --security-opt=no-new-privileges \
 --pids-limit=128 --memory=768m --cpus=2 \
 -e CI=true -e CI_WORKER_RUNTIME=true \
 -e DATABASE_URL=postgresql://postgres:ci-loopback-only@127.0.0.1:5432/interpreters_e2e \
 -e NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:18081 \
 -e SUPABASE_SERVICE_ROLE_KEY=ci-synthetic-storage-key-not-production \
 --mount "type=bind,source=$PWD/src/lib/roleplay/orphan-mp3-inventory.ts,target=/app/ci-audio-inventory.ts,readonly" \
 --entrypoint node "$worker_image" --experimental-strip-types --input-type=module - < scripts/ci/verify-worker-runtime-isolated.mjs
[[ "$(query -Atc "SELECT status::text||':'||attempts FROM public.roleplay_audio_jobs WHERE id='ci-job'")" == COMPLETED:3 ]]
