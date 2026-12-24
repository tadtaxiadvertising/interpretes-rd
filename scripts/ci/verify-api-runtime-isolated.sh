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
# Match the exact digest pinned by the workflow, never a mutable local tag.
pg_ref='public.ecr.aws/docker/library/postgres@sha256:a58e0deb74f7f4e9241cabc21dc18b9ba9d1e6d311fe099edbfd52fc8692c811'
pg_image="$(docker_local image inspect --format '{{.Id}}' "$pg_ref")"
api_image="$(docker_local image inspect --format '{{.Id}}' interpreters-api:ci)"
worker_image="$(docker_local image inspect --format '{{.Id}}' roleplay-audio-worker:ci)"
frontend_image="$(docker_local image inspect --format '{{.Id}}' interpreters-frontend:ci)"
[[ "$frontend_image" =~ ^sha256:[a-f0-9]{64}$ ]]
[[ "$(docker_local image inspect --format '{{len .Config.Volumes}}' "$frontend_image")" == 0 ]]
bash scripts/ci/verify-web-image-offline.sh frontend "$frontend_image" "$GITHUB_SHA"
[[ "$worker_image" =~ ^sha256:[a-f0-9]{64}$ ]]
[[ "$(docker_local image inspect --format '{{len .Config.Volumes}}' "$worker_image")" == 0 ]]
bash scripts/ci/verify-worker-image-offline.sh "$worker_image" "$GITHUB_SHA"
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
worker_name="ci-joint-worker-$nonce"
frontend_name="ci-joint-frontend-$nonce"
frontend_created=false
browser_name="ci-joint-browser-$nonce"
browser_pid=""
conversion_worker_created=false
worker_pid=""
tmp="$(mktemp -d)"
pg_created=false
cleanup() {
 local status=$?
 trap - EXIT
 if [[ "$conversion_worker_created" == true ]]; then
   docker_local rm -f -v "$worker_name" >/dev/null 2>&1 || status=1
 fi
 if docker_local inspect --type container "$browser_name" >/dev/null 2>&1; then
   docker_local rm -f -v "$browser_name" >/dev/null 2>&1 || status=1
 fi
 if [[ -n "$browser_pid" ]]; then wait "$browser_pid" || status=1; fi
 if [[ "$frontend_created" == true ]]; then
   docker_local rm -f -v "$frontend_name" >/dev/null 2>&1 || status=1
 fi
 if docker_local inspect --type container "$worker_name" >/dev/null 2>&1; then
   docker_local rm -f -v "$worker_name" >/dev/null 2>&1 || status=1
 fi
 if [[ -n "$worker_pid" ]]; then wait "$worker_pid" || status=1; fi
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
# Seed the complete Prisma-generated schema, not the minimal worker fixture.
docker_local exec -i "$pg_name" psql -X -q -v ON_ERROR_STOP=1 --single-transaction -f - -U postgres -d interpreters_e2e <<'SQL'
CREATE TABLE public.ci_runtime_barrier(
 singleton boolean PRIMARY KEY CHECK(singleton),
 phase text NOT NULL CHECK(phase IN ('WAITING','DOWNLOADING','RELEASED','COMPLETED'))
);
INSERT INTO public.ci_runtime_barrier VALUES(true,'WAITING');
INSERT INTO public.roleplay_sessions(id,base_audio_url,updated_at) VALUES('ci-session','http://127.0.0.1:18081/ci/base.webm',now());
INSERT INTO public.roleplay_scenarios(id,session_id,"order",title,base_audio_url,expected_keys)
 VALUES('ci-scenario','ci-session',1,'Synthetic scenario','http://127.0.0.1:18081/ci/base.webm',ARRAY[]::text[]);
INSERT INTO public.roleplay_responses(id,scenario_id,source_audio_path) VALUES('ci-response','ci-scenario','ci/source.webm');
INSERT INTO public.roleplay_audio_jobs(id,session_id,scenario_id,source_audio_path,updated_at)
 VALUES('ci-job','ci-session','ci-scenario','ci/source.webm',now());
SQL
# Run the actual Next standalone entrypoint in the same private namespace.
# Readiness probes execute inside this container, never on the host network.
start_frontend() {
 local auth_origin="$1" opening=false
 [[ "$auth_origin" == http://127.0.0.1:3000 || "$auth_origin" == http://127.0.0.1:18081 ]] || return 78
 if [[ "$auth_origin" == http://127.0.0.1:18081 ]]; then opening=true; fi
docker_local run --detach --pull=never --name "$frontend_name" \
 --network "container:$pg_name" --read-only --no-healthcheck \
 --tmpfs /tmp:rw,nosuid,nodev,size=32m,mode=1777 \
 --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=128 --memory=768m --cpus=2 \
 -e CI=true -e HOSTNAME=127.0.0.1 -e PORT=3000 \
 -e DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/interpreters_e2e \
 -e NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:18081 -e NEXT_PUBLIC_SUPABASE_ANON_KEY=ci-synthetic-anon-key \
 -e SUPABASE_SERVICE_ROLE_KEY=ci-synthetic-browser-service-key \
 -e NEXT_PUBLIC_API_URL=http://127.0.0.1:4000 \
 -e AUTH_SECRET=synthetic-next-auth-ci-only-not-production-2026 \
 -e ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
 -e AUTH_URL="$auth_origin" -e NEXTAUTH_URL="$auth_origin" \
 -e ROLEPLAY_BILINGUAL_OPENING_API_ENABLED="$opening" -e ROLEPLAY_BILINGUAL_OPENING_UI_ENABLED="$opening" \
 -e NEXT_TELEMETRY_DISABLED=1 "$frontend_image" >/dev/null
frontend_created=true
[[ "$(docker_local inspect --format '{{.Image}}' "$frontend_name")" == "$frontend_image" ]]
frontend_ready=false
for _ in $(seq 1 30); do
 if docker_local exec "$frontend_name" node -e 'fetch("http://127.0.0.1:3000/api/health",{signal:AbortSignal.timeout(1000)}).then(async r=>{if(r.status!==200||(await r.json()).status!=="healthy")process.exitCode=1}).catch(()=>{process.exitCode=1})' >/dev/null 2>&1; then frontend_ready=true; break; fi
 sleep 1
done
[[ "$frontend_ready" == true ]]
}
start_frontend http://127.0.0.1:3000
echo 'CI frontend runtime: verified image started with private loopback.'
timeout --kill-after=5s 125s docker --host unix:///var/run/docker.sock run --rm -i --pull=never \
 --name "$worker_name" --network "container:$pg_name" --read-only --no-healthcheck \
 --tmpfs /tmp:rw,nosuid,nodev,size=32m,mode=1777 --cap-drop=ALL --security-opt=no-new-privileges \
 --pids-limit=128 --memory=768m --cpus=2 \
 -e CI=true -e CI_WORKER_RUNTIME=true -e CI_API_WORKER_JOINT=true \
 -e DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/interpreters_e2e \
 -e NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:18081 \
 -e SUPABASE_SERVICE_ROLE_KEY=ci-synthetic-storage-key-not-production \
 --entrypoint node "$worker_image" --input-type=module - < scripts/ci/verify-worker-runtime-isolated.mjs &
worker_pid=$!

timeout --kill-after=5s 150s docker --host unix:///var/run/docker.sock run --rm --pull=never \
 --name "$api_name" --network "container:$pg_name" --read-only --no-healthcheck \
 --tmpfs /tmp:rw,nosuid,nodev,size=32m,mode=1777 --cap-drop=ALL --security-opt=no-new-privileges \
 --pids-limit=128 --memory=768m --cpus=2 \
 -e CI=true -e API_AUTH_SMOKE=true -e CI_API_PRIVATE_LOOPBACK=true -e CI_API_WORKER_JOINT=true -e CI_FRONTEND_JOINT=true \
 -e EXPECTED_API_BUILD_SHA="$GITHUB_SHA" -e GIT_SHA=0000000000000000000000000000000000000000 \
 -e DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/interpreters_e2e \
 -e JWT_SECRET=synthetic-api-auth-ci-only-not-production-2026 \
 --mount "type=bind,source=$PWD/scripts/ci/verify-api-auth-runtime.mjs,target=/app/verify-api-auth-runtime.mjs,readonly" \
 --mount "type=bind,source=$PWD/src/lib/api-client.ts,target=/app/ci-frontend-api-client.ts,readonly" \
 --entrypoint node "$api_image" --experimental-strip-types /app/verify-api-auth-runtime.mjs
[[ "$(query "SELECT count(*) FROM public.rbac_users")" == 0 ]]
wait "$worker_pid"
worker_pid=""
[[ "$(query "SELECT phase FROM public.ci_runtime_barrier WHERE singleton=true")" == COMPLETED ]]
[[ "$(query "SELECT status::text FROM public.roleplay_audio_jobs WHERE id='ci-job'")" == COMPLETED ]]
[[ "$(query "SELECT audio_status::text FROM public.roleplay_responses WHERE id='ci-response'")" == READY ]]
echo 'CI API runtime: authentication, authorization and cleanup verified in private loopback namespace.'
[[ "$(docker_local inspect --format '{{.State.Running}}' "$frontend_name")" == true ]]
echo 'CI joint frontend, API and worker: shared loopback and final audio state verified.'
# Restart the exact verified frontend image with the browser-facing origin.
# The private fixture now serves Auth/Storage and forwards all other paths
# to the fixed frontend loopback port. CSP 'self' permits SDK uploads without
# modifying the compiled policy or using an external origin.
docker_local rm -f -v "$frontend_name" >/dev/null
frontend_created=false
# Apply reviewed staged SQL only to the disposable network-none clone.
[[ "$(query "SELECT to_regclass('public.roleplay_bilingual_openings') IS NULL")" == t ]]
docker_local exec -i "$pg_name" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d interpreters_e2e < docs/operations/staged-sql/roleplay-bilingual-openings.sql
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_openings")" == 0 ]]
start_frontend http://127.0.0.1:18081

[[ "$(query "SELECT count(*) FROM public.rbac_users")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.user_profiles")" == 0 ]]
query "INSERT INTO public.rbac_users(id,email,name,password,role,\"createdAt\",\"updatedAt\") VALUES('ci-browser-user','ci-browser@example.test','Synthetic Browser','\$2a\$10\$abcdefghijklmnopqrstuuVXbUTOOH4bACvrZgQpeM.CiieeH/v02','INTERPRETER',now(),now())"
# Synthetic recruitment ownership fixtures. No real candidate or invitation.
docker_local exec -i "$pg_name" psql -X -q -v ON_ERROR_STOP=1 --single-transaction -f - -U postgres -d interpreters_e2e <<'SQL'
INSERT INTO public.rbac_users(id,email,name,password,role,"createdAt","updatedAt")
 VALUES('ci-browser-candidate-user','ci-browser-candidate-auth@example.test','Synthetic Candidate','$2a$10$abcdefghijklmnopqrstuuVXbUTOOH4bACvrZgQpeM.CiieeH/v02','INTERPRETER',now(),now());
INSERT INTO public.recruitment_candidates(id,name,email) VALUES
 (910001,'Synthetic Candidate','ci-browser-candidate@example.test'),
 (910002,'Other Synthetic Candidate','ci-browser-other@example.test');
INSERT INTO public.recruitment_applications(id,candidate_id,updated_at) VALUES
 ('ci-browser-application-own',910001,now()),('ci-browser-application-other',910002,now());
UPDATE public.recruitment_applications SET status='ROLEPLAY_IN_PROGRESS',"currentStep"='ROLEPLAY'
 WHERE id='ci-browser-application-own';
UPDATE public.recruitment_applications SET status='ROLEPLAY_PENDING',"currentStep"='ROLEPLAY'
 WHERE id='ci-browser-application-other';
INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,base_audio_url,status,updated_at,requires_bilingual_opening) VALUES
 ('ci-browser-roleplay-own',910001,'https://kzbkygppplknynrwmtmf.supabase.co/__ci_synthetic__/base.wav','INVITED',now(),true),
 ('ci-browser-roleplay-foreign',910002,'https://audio.example.test/ci-foreign.webm','INVITED',now(),true);
INSERT INTO public.roleplay_scenarios(id,session_id,"order",title,base_audio_url,expected_keys,studio_language,studio_turn,studio_speaker,source_start_sec,source_end_sec) VALUES
 ('ci-browser-scenario-own','ci-browser-roleplay-own',1,'Synthetic scenario','https://kzbkygppplknynrwmtmf.supabase.co/__ci_synthetic__/base.wav',ARRAY['ci-private-evaluator-key'],'en',1,'Synthetic speaker',0,1),
 ('ci-browser-scenario-foreign','ci-browser-roleplay-foreign',1,'Other synthetic scenario','https://audio.example.test/ci-foreign.webm',ARRAY['ci-foreign-evaluator-key'],'en',1,'Synthetic speaker',0,1);
UPDATE public.roleplay_scenarios SET duration_limit_sec=3,"order"=0 WHERE id='ci-browser-scenario-own';
INSERT INTO public.roleplay_access(id,session_id,token_hash,invite_code,expires_at) VALUES
 ('ci-browser-access-own','ci-browser-roleplay-own',encode(sha256(convert_to('ci-browser-own-roleplay-token','UTF8')),'hex'),'CI-OWN-ONLY',now()+interval '1 hour'),
 ('ci-browser-access-foreign','ci-browser-roleplay-foreign',encode(sha256(convert_to('ci-browser-foreign-roleplay-token','UTF8')),'hex'),'CI-OTHER-ONLY',now()+interval '1 hour');
SQL
browser_version="$(node -p "require('./package-lock.json').packages['node_modules/playwright'].version")"
[[ "$browser_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$(node -p "require('./node_modules/playwright/package.json').version")" == "$browser_version" ]]
[[ "$(node -p "require('./node_modules/playwright-core/package.json').version")" == "$browser_version" ]]
browser_image="$(docker_local image inspect --format '{{.Id}}' "mcr.microsoft.com/playwright:v$browser_version-noble")"
[[ "$browser_image" =~ ^sha256:[a-f0-9]{64}$ ]]
[[ "$(docker_local image inspect --format '{{len .Config.Volumes}}' "$browser_image")" == 0 ]]
timeout --kill-after=5s 720s docker --host unix:///var/run/docker.sock run --rm --pull=never \
 --name "$browser_name" --network "container:$pg_name" --read-only --no-healthcheck \
 --user pwuser --workdir /fixture --shm-size=256m \
 --tmpfs /tmp:rw,nosuid,nodev,size=256m,mode=1777 \
 --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=256 --memory=1536m --cpus=2 \
 -e CI=true -e CI_PRIVATE_BROWSER=true -e HOME=/tmp \
 --mount "type=bind,source=$PWD/scripts/ci/verify-frontend-browser-isolated.mjs,target=/fixture/probe.mjs,readonly" \
 --mount "type=bind,source=$PWD/node_modules/playwright,target=/fixture/node_modules/playwright,readonly" \
 --mount "type=bind,source=$PWD/node_modules/playwright-core,target=/fixture/node_modules/playwright-core,readonly" \
 --entrypoint node "$browser_image" /fixture/probe.mjs &
browser_pid=$!
# Do not start a worker until the browser has confirmed and reloaded its
# recording. The control endpoint is a test-only barrier, not a runtime API.
upload_rejection_control() {
 docker_local exec "$frontend_name" node -e '
 const method=process.argv[1],phase=Number(process.argv[2]);
 const headers={apikey:"ci-synthetic-browser-worker-key",authorization:"Bearer ci-synthetic-browser-worker-key"};
 if(method==="POST")headers["content-type"]="application/json";
 fetch("http://127.0.0.1:18081/__ci_upload_rejection_control",{method,headers,
   ...(method==="POST"?{body:JSON.stringify({phase})}:{}),signal:AbortSignal.timeout(2000)})
   .then(r=>{if(r.status!==200)process.exitCode=1}).catch(()=>{process.exitCode=1});
 ' "$@"
}
for phase in 1 2; do
 rejection_ready=false
 for _ in $(seq 1 150); do
  kill -0 "$browser_pid" 2>/dev/null || { wait "$browser_pid"; exit 1; }
  if upload_rejection_control GET "$phase" >/dev/null 2>&1; then rejection_ready=true; break; fi
  sleep 1
 done
 [[ "$rejection_ready" == true ]]
 [[ "$(query "SELECT count(*) FROM public.roleplay_responses WHERE scenario_id='ci-browser-scenario-own'")" == 0 ]]
 [[ "$(query "SELECT count(*) FROM public.roleplay_audio_jobs WHERE session_id='ci-browser-roleplay-own'")" == 0 ]]
 [[ "$(query "SELECT count(*) FROM public.roleplay_sessions s JOIN public.roleplay_access a ON a.session_id=s.id WHERE s.id='ci-browser-roleplay-own' AND s.status IN ('STARTED','IN_PROGRESS') AND s.current_scenario_index=0 AND s.submitted_at IS NULL AND a.used_at IS NULL")" == 1 ]]
 echo 'CI upload rejection: no response, job, cursor advancement or invitation consumption.'
 upload_rejection_control POST "$phase"
done
conversion_control() {
 docker_local exec "$frontend_name" node -e '
 const method=process.argv[1],path=process.argv[2];
 const headers={apikey:"ci-synthetic-browser-worker-key",authorization:"Bearer ci-synthetic-browser-worker-key"};
 if(method==="POST")headers["content-type"]="application/json";
 fetch("http://127.0.0.1:18081/__ci_conversion_control",{method,headers,
   ...(method==="POST"?{body:JSON.stringify({path})}:{}),signal:AbortSignal.timeout(2000)})
   .then(r=>{if(r.status!==200)process.exitCode=1}).catch(()=>{process.exitCode=1});
 ' "$@"
}
conversion_ready=false
for _ in $(seq 1 150); do
 kill -0 "$browser_pid" 2>/dev/null || { wait "$browser_pid"; exit 1; }
 if conversion_control GET >/dev/null 2>&1; then conversion_ready=true; break; fi
 sleep 1
done
[[ "$conversion_ready" == true ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_openings o JOIN public.roleplay_bilingual_opening_reservations r ON r.session_id=o.session_id AND r.source_audio_path=o.source_audio_path JOIN public.roleplay_sessions s ON s.id=o.session_id WHERE o.session_id='ci-browser-roleplay-own' AND s.requires_bilingual_opening AND o.duration_sec BETWEEN 1 AND 10 AND o.confirmed_at IS NOT NULL AND r.verification_id IS NOT NULL")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_openings")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_opening_reservations")" == 1 ]]
echo 'CI bilingual opening: one decoded opening, matching reservation and no foreign opening.'
[[ "$(query "SELECT count(*) FROM public.roleplay_responses r JOIN public.roleplay_audio_jobs j ON j.scenario_id=r.scenario_id AND j.source_audio_path=r.source_audio_path WHERE r.scenario_id='ci-browser-scenario-own' AND r.audio_status='UPLOADED' AND r.duration_sec=3 AND r.processed_audio_path IS NULL AND j.status='PENDING' AND j.attempts=0 AND j.locked_by IS NULL")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_audio_jobs WHERE status <> 'COMPLETED'")" == 1 ]]
docker_local run --detach --pull=never --name "$worker_name" \
 --network "container:$pg_name" --read-only --no-healthcheck \
 --tmpfs /tmp:rw,nosuid,nodev,size=32m,mode=1777 --cap-drop=ALL --security-opt=no-new-privileges \
 --pids-limit=128 --memory=768m --cpus=2 \
 -e CI=true -e DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/interpreters_e2e \
 -e NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:18081 \
 -e SUPABASE_SERVICE_ROLE_KEY=ci-synthetic-browser-worker-key \
 -e ROLEPLAY_AUDIO_WORKER_ID=ci-browser-conversion "$worker_image" >/dev/null
conversion_worker_created=true
[[ "$(docker_local inspect --format '{{.Image}}' "$worker_name")" == "$worker_image" ]]
converted=false
for _ in $(seq 1 45); do
 kill -0 "$browser_pid" 2>/dev/null || { wait "$browser_pid"; exit 1; }
 [[ "$(docker_local inspect --format '{{.State.Running}}' "$worker_name")" == true ]]
 state="$(query "SELECT status::text||':'||attempts FROM public.roleplay_audio_jobs WHERE session_id='ci-browser-roleplay-own'")"
 case "$state" in
 COMPLETED:1) converted=true; break;;
 PENDING:0|PROCESSING:1) ;;
 *) echo 'CI browser conversion: unexpected job state or retry' >&2; exit 1;;
 esac
 sleep 1
done
[[ "$converted" == true ]]
processed_path="$(query "SELECT r.processed_audio_path FROM public.roleplay_responses r JOIN public.roleplay_audio_jobs j ON j.scenario_id=r.scenario_id AND j.source_audio_path=r.source_audio_path WHERE r.scenario_id='ci-browser-scenario-own' AND r.audio_status='READY' AND r.processing_error IS NULL AND j.status='COMPLETED' AND j.attempts=1 AND j.completed_at IS NOT NULL AND j.locked_at IS NULL AND j.locked_by IS NULL AND j.last_error IS NULL")"
[[ "$processed_path" =~ ^responses/ci-browser-roleplay-own/ci-browser-scenario-own/[a-f0-9-]{36}\.[a-f0-9-]{36}\.mp3$ ]]
[[ "$(query "SELECT count(*) FROM public.notifications")" == 0 ]]
docker_local stop --time 10 "$worker_name" >/dev/null
[[ "$(docker_local inspect --format '{{.State.ExitCode}}' "$worker_name")" == 0 ]]
docker_local rm -v "$worker_name" >/dev/null
conversion_worker_created=false
conversion_control POST "$processed_path"
assessment_control() {
 docker_local exec "$frontend_name" node -e '
 const method=process.argv[1];
 const headers={apikey:"ci-synthetic-browser-worker-key",authorization:"Bearer ci-synthetic-browser-worker-key"};
 if(method==="POST")headers["content-type"]="application/json";
 fetch("http://127.0.0.1:18081/__ci_assessment_control",{method,headers,
   ...(method==="POST"?{body:JSON.stringify({phase:"ASSESSMENT_PERSISTED"})}:{}),signal:AbortSignal.timeout(2000)})
   .then(r=>{if(r.status!==200)process.exitCode=1}).catch(()=>{process.exitCode=1});
 ' "$1"
}
assessment_ready=false
for _ in $(seq 1 45); do
 kill -0 "$browser_pid" 2>/dev/null || { wait "$browser_pid"; exit 1; }
 if assessment_control GET >/dev/null 2>&1; then assessment_ready=true; break; fi
 sleep 1
done
[[ "$assessment_ready" == true ]]
assert_assessment_pending() {
 [[ "$(query "SELECT count(*) FROM public.roleplay_sessions s JOIN public.roleplay_access a ON a.session_id=s.id JOIN public.recruitment_applications p ON p.candidate_id=s.recruitment_candidate_id JOIN public.roleplay_scenarios sc ON sc.session_id=s.id JOIN public.roleplay_responses r ON r.scenario_id=sc.id WHERE s.id='ci-browser-roleplay-own' AND s.status='IN_PROGRESS' AND s.current_scenario_index=1 AND s.submitted_at IS NULL AND a.used_at IS NULL AND p.status='ROLEPLAY_IN_PROGRESS' AND p.\"currentStep\"='ROLEPLAY' AND p.version=0 AND r.\"selfScore\"::jsonb=jsonb_build_object('protocol',8,'interpretation',9,'language',7,'service',10,'technical',6,'criticalError',false) AND r.self_notes='CI synthetic assessment: review complete.'")" == 1 ]]
 [[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id IN ('ci-browser-application-own','ci-browser-application-other')")" == 0 ]]
}
assert_assessment_pending
echo 'CI browser submission: assessed but not yet submitted; invitation and pipeline unchanged.'
# Provision only synthetic linked profiles after the original capture tests.
# These are the actual notification recipients and admin layout identity.
docker_local exec -i "$pg_name" psql -X -q -v ON_ERROR_STOP=1 --single-transaction -f - -U postgres -d interpreters_e2e <<'SQL'
INSERT INTO public.rbac_users(id,email,name,password,role,"createdAt","updatedAt")
 VALUES('ci-browser-admin-user','ci-browser-admin@example.test','Synthetic QA Admin','$2a$10$abcdefghijklmnopqrstuuVXbUTOOH4bACvrZgQpeM.CiieeH/v02','ADMIN',now(),now());
INSERT INTO public.user_profiles(id,email,display_name,role) VALUES
 ('00000000-0000-4000-8000-000000000091','ci-browser-admin@example.test','Synthetic QA Admin','admin'),
 ('00000000-0000-4000-8000-000000000092','ci-browser-candidate@example.test','Synthetic Candidate','candidate');
SQL
# Only synthetic profiles in the isolated database. Keep admin credentials
# unprovisioned until the existing QA supervisor has verified submission.
docker_local exec -i "$pg_name" psql -X -q -v ON_ERROR_STOP=1 --single-transaction -f - -U postgres -d interpreters_e2e <<'SQL'
INSERT INTO public.user_profiles(id,email,display_name,role,onboarding_complete)
 VALUES('11111111-1111-4111-8111-111111111111','ci-browser-qa@example.test','Synthetic QA','admin',true),
 ('33333333-3333-4333-8333-333333333333','ci-browser-candidate@example.test','Synthetic Candidate','candidate',true);
SQL
# Replace only the synthetic frontend, using the same pinned image and origin.
# Browser fixture and isolated PostgreSQL stay alive across the interruption.
prior_frontend_id="$(docker_local inspect --type container --format '{{.Id}}' "$frontend_name")"
[[ "$prior_frontend_id" =~ ^[a-f0-9]{64}$ ]]
docker_local rm -f -v "$frontend_name" >/dev/null
frontend_created=false
start_frontend http://127.0.0.1:18081
next_frontend_id="$(docker_local inspect --type container --format '{{.Id}}' "$frontend_name")"
[[ "$next_frontend_id" =~ ^[a-f0-9]{64}$ && "$next_frontend_id" != "$prior_frontend_id" ]]
[[ "$(docker_local inspect --type container --format '{{.Image}}' "$frontend_name")" == "$frontend_image" ]]
assert_assessment_pending
echo 'CI browser recovery: replaced private frontend; pending assessment and invitation preserved.'
assessment_control POST
submission_status_control() {
 docker_local exec "$frontend_name" node -e '
 const method=process.argv[1];
 const headers={apikey:"ci-synthetic-browser-worker-key",authorization:"Bearer ci-synthetic-browser-worker-key"};
 if(method==="POST")headers["content-type"]="application/json";
 fetch("http://127.0.0.1:18081/__ci_submission_control",{method,headers,
   ...(method==="POST"?{body:JSON.stringify({phase:"SUBMISSION_PERSISTED"})}:{}),signal:AbortSignal.timeout(2000)})
   .then(r=>{if(r.status!==200)process.exitCode=1}).catch(()=>{process.exitCode=1});
 ' "$1"
}
qa_ready=false
for _ in $(seq 1 45); do
 kill -0 "$browser_pid" 2>/dev/null || { wait "$browser_pid"; exit 1; }
 if submission_status_control GET >/dev/null 2>&1; then qa_ready=true; break; fi
 sleep 1
done
[[ "$qa_ready" == true ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_sessions s JOIN public.roleplay_access a ON a.session_id=s.id WHERE s.id='ci-browser-roleplay-own' AND s.status='SUBMITTED' AND s.current_scenario_index=1 AND s.submitted_at IS NOT NULL AND s.evaluator_id IS NULL AND s.qa_score_id IS NULL AND a.used_at>=s.submitted_at")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-own' AND status='ROLEPLAY_REVIEW' AND \"currentStep\"='ROLEPLAY_REVIEW' AND version=1")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id='ci-browser-application-own' AND event_type='ROLEPLAY_SUBMITTED'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.qa_scores")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.notifications")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.notifications WHERE user_id='00000000-0000-4000-8000-000000000091' AND title='Roleplay pendiente de revisión' AND category='recruitment' AND link='/recruitment'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.notifications WHERE user_id='00000000-0000-4000-8000-000000000092' AND title='Roleplay en revisión' AND category='recruitment' AND link='/candidate'")" == 1 ]]
submission_control() {
 docker_local exec "$frontend_name" node -e '
 const method=process.argv[1];
 const headers={apikey:"ci-synthetic-browser-worker-key",authorization:"Bearer ci-synthetic-browser-worker-key"};
 if(method==="POST")headers["content-type"]="application/json";
 fetch("http://127.0.0.1:18081/__ci_submission_control",{method,headers,
   ...(method==="POST"?{body:JSON.stringify({phase:"SUBMISSION_PERSISTED"})}:{}),signal:AbortSignal.timeout(2000)})
   .then(r=>{if(r.status!==200)process.exitCode=1}).catch(()=>{process.exitCode=1});
 ' "$1"
}
echo 'CI browser QA: submission committed and correctly addressed notifications verified before evaluator login.'
submission_control POST
wait "$browser_pid"
browser_pid=""
qa_control() {
 docker_local exec "$frontend_name" node -e '
 const command=process.argv[1],phase=Number(process.argv[2]),diagnostics=command==="DIAG";
 const method=diagnostics?"GET":command;
 const headers={apikey:"ci-synthetic-browser-worker-key",authorization:"Bearer ci-synthetic-browser-worker-key"};
 if(method==="POST")headers["content-type"]="application/json";
 fetch("http://127.0.0.1:18081/__ci_qa_control"+(diagnostics?"?diagnostics=1":""),{method,headers,
   ...(method==="POST"?{body:JSON.stringify({phase})}:{}),signal:AbortSignal.timeout(2000)})
   .then(async r=>{if(r.status!==200){process.exitCode=1;return;}if(diagnostics)console.log(await r.text());}).catch(()=>{process.exitCode=1});
 ' "$@"
}
wait_qa_phase() {
 local phase="$1" ready=false
 for _ in $(seq 1 90); do
  # A browser failure is also a diagnostic event. Do not exit before
  # collecting the isolated DB counts, even if the fixture already closed.
  if ! kill -0 "$browser_pid" 2>/dev/null; then break; fi
  if qa_control GET "$phase" >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
 done
 if [[ "$ready" != true ]]; then
  echo "CI administrative QA: phase $phase not reached; collecting bounded synthetic diagnostics."
  qa_control DIAG "$phase" || true
  echo "CI administrative QA timeout state: evaluated=$(query "SELECT count(*) FROM public.roleplay_sessions WHERE id='ci-browser-roleplay-own' AND status='EVALUATED'") scores=$(query "SELECT count(*) FROM public.qa_scores") rubrics=$(query "SELECT count(*) FROM public.roleplay_bilingual_opening_reviews") interview=$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-own' AND status='INTERVIEW_PENDING'")"
  return 1
 fi
}
wait_qa_phase 1
echo 'CI browser conversion: committed READY/COMPLETED with one attempt and graceful worker exit.'
[[ "$(query "SELECT count(*) FROM public.rbac_users WHERE id='ci-browser-user' AND role='INTERPRETER'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.user_profiles")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.rbac_users WHERE id='ci-browser-admin-user' AND role='ADMIN'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.rbac_users WHERE role='ADMIN'")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.rbac_users WHERE id='ci-browser-candidate-user' AND role='INTERPRETER'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_sessions s JOIN public.roleplay_access a ON a.session_id=s.id WHERE s.id='ci-browser-roleplay-own' AND s.status='EVALUATED' AND s.current_scenario_index=1 AND s.submitted_at IS NOT NULL AND s.evaluator_id='ci-browser-admin-user' AND s.qa_score_id IS NOT NULL AND s.review_started_at>=s.submitted_at AND s.evaluated_at>=s.review_started_at AND a.started_at IS NOT NULL AND a.validated_at>=a.started_at AND a.used_at>=s.submitted_at")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_sessions s JOIN public.roleplay_access a ON a.session_id=s.id WHERE s.id='ci-browser-roleplay-foreign' AND s.status='INVITED' AND a.started_at IS NULL AND a.validated_at IS NULL AND a.used_at IS NULL")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_responses WHERE scenario_id='ci-browser-scenario-foreign'")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_responses r JOIN public.roleplay_audio_jobs j ON j.scenario_id=r.scenario_id AND j.source_audio_path=r.source_audio_path WHERE r.scenario_id='ci-browser-scenario-own' AND r.audio_status='READY' AND r.duration_sec=3 AND r.submitted_at IS NOT NULL AND r.processed_audio_path IS NOT NULL AND r.processing_error IS NULL AND j.session_id='ci-browser-roleplay-own' AND j.status='COMPLETED' AND j.attempts=1 AND j.locked_at IS NULL AND j.locked_by IS NULL AND j.completed_at IS NOT NULL AND r.source_audio_path ~ '^responses/ci-browser-roleplay-own/ci-browser-scenario-own/[a-f0-9-]{36}[.]webm$'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_responses WHERE scenario_id='ci-browser-scenario-own'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_responses r WHERE r.scenario_id='ci-browser-scenario-own' AND r.\"selfScore\"::jsonb=jsonb_build_object('protocol',8,'interpretation',9,'language',7,'service',10,'technical',6,'criticalError',false) AND r.self_notes='CI synthetic assessment: review complete.' AND r.processed_audio_path='$processed_path'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-own' AND status='INTERVIEW_PENDING' AND \"currentStep\"='INTERVIEW' AND version=2 AND last_actor_id='ci-browser-admin-user'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id='ci-browser-application-own' AND event_type='ROLEPLAY_SUBMITTED' AND from_status='ROLEPLAY_IN_PROGRESS' AND to_status='ROLEPLAY_REVIEW' AND actor_type='candidate' AND actor_id='910001'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id IN ('ci-browser-application-own','ci-browser-application-other')")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id='ci-browser-application-own' AND event_type='ROLEPLAY_PASSED' AND from_status='ROLEPLAY_REVIEW' AND to_status='INTERVIEW_PENDING' AND actor_type='admin' AND actor_id='ci-browser-admin-user'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-other' AND status='ROLEPLAY_PENDING' AND \"currentStep\"='ROLEPLAY' AND version=0")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_candidates WHERE id=910002 AND result_roleplay IS NULL")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_candidates WHERE id=910001 AND result_roleplay=86")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.qa_scores")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.qa_scores q JOIN public.roleplay_sessions s ON s.qa_score_id=q.id WHERE s.id='ci-browser-roleplay-own' AND q.auditor='ci-browser-admin@example.test' AND q.interpreter_id IS NULL AND q.production_log_id IS NULL AND q.protocol_score=9 AND q.interpretation_score=8.5 AND q.language_score=8 AND q.service_score=9.5 AND q.technical_score=7 AND q.total_score=85.75 AND q.critical_error=false AND q.accion_requerida='Ninguna' AND q.comentarios='CI synthetic QA: approved.'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.notifications")" == 4 ]]
[[ "$(query "SELECT count(*) FROM public.notifications WHERE user_id='00000000-0000-4000-8000-000000000091' AND title IN ('Roleplay pendiente de revisión','Entrevista pendiente') AND category='recruitment' AND link='/recruitment'")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.notifications WHERE user_id='00000000-0000-4000-8000-000000000092' AND title IN ('Roleplay en revisión','Etapa de entrevista') AND category='recruitment' AND link='/candidate'")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_candidates WHERE id IN (910001,910002) AND result_roleplay IS NULL")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.notifications")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.notifications WHERE user_id='11111111-1111-4111-8111-111111111111' AND title='Roleplay pendiente de revisión' AND category='recruitment' AND link='/recruitment'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.notifications WHERE user_id='33333333-3333-4333-8333-333333333333' AND title='Roleplay en revisión' AND category='recruitment' AND link='/candidate'")" == 1 ]]
echo 'CI browser QA: submission and its two addressed notifications verified.'
[[ "$(query "SELECT count(*) FROM public.roleplay_audio_jobs")" == 2 ]]
query "BEGIN; DELETE FROM public.roleplay_sessions WHERE id IN ('ci-browser-roleplay-own','ci-browser-roleplay-foreign'); DELETE FROM public.recruitment_candidates WHERE id IN (910001,910002); DELETE FROM public.qa_scores WHERE auditor='ci-browser-admin@example.test'; DELETE FROM public.notifications WHERE user_id IN ('00000000-0000-4000-8000-000000000091','00000000-0000-4000-8000-000000000092'); DELETE FROM public.user_profiles WHERE id IN ('00000000-0000-4000-8000-000000000091','00000000-0000-4000-8000-000000000092'); DELETE FROM public.rbac_users WHERE id IN ('ci-browser-user','ci-browser-candidate-user','ci-browser-admin-user'); COMMIT;"
[[ "$(query "SELECT count(*) FROM public.recruitment_candidates WHERE id IN (910001,910002)")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id IN ('ci-browser-application-own','ci-browser-application-other')")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id IN ('ci-browser-application-own','ci-browser-application-other')")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_access WHERE id IN ('ci-browser-access-own','ci-browser-access-foreign')")" == 0 ]]
echo 'CI roleplay entry: own audio READY, assessment persisted, invitation consumed at submission, QA score persisted, interview transition and two audit events; foreign invitation unchanged; fixtures removed.'
# Provision admin only after the original candidate-only assertions.
[[ "$(query "SELECT count(*) FROM public.qa_scores")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_opening_reviews")" == 0 ]]
docker_local exec -i "$pg_name" psql -X -q -v ON_ERROR_STOP=1 --single-transaction -f - -U postgres -d interpreters_e2e <<'SQL'
INSERT INTO public.rbac_users(id,email,name,password,role,"createdAt","updatedAt")
 VALUES('ci-browser-qa-user','ci-browser-qa@example.test','Synthetic QA','$2a$10$abcdefghijklmnopqrstuuVXbUTOOH4bACvrZgQpeM.CiieeH/v02','ADMIN',now(),now()),
 ('ci-browser-qa-other-user','ci-browser-qa-other@example.test','Synthetic QA Other','$2a$10$abcdefghijklmnopqrstuuVXbUTOOH4bACvrZgQpeM.CiieeH/v02','ADMIN',now(),now());
INSERT INTO public.user_profiles(id,email,display_name,role,onboarding_complete)
 VALUES('22222222-2222-4222-8222-222222222222','ci-browser-qa-other@example.test','Synthetic QA Other','admin',true);
SQL
qa_control POST 1
wait_qa_phase 2
[[ "$(query "SELECT count(*) FROM public.roleplay_sessions WHERE id='ci-browser-roleplay-own' AND status='SUBMITTED' AND evaluator_id IS NULL AND qa_score_id IS NULL AND review_started_at IS NULL")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.qa_scores")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_opening_reviews")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-own' AND status='ROLEPLAY_REVIEW' AND version=1")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id='ci-browser-application-own'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_candidates WHERE id=910001 AND result_roleplay IS NULL")" == 1 ]]
echo 'CI administrative QA rejection: incomplete opening rubric left session, scores and recruitment unchanged.'
# Inject a real SQL failure after the action has attempted the complete QA
# writes and the application UPDATE. This exists ONLY in the disposable
# network-none CI database. The trigger validates the in-transaction state,
# then increments a nontransactional sequence as proof the fault was reached.
docker_local exec -i "$pg_name" psql -X -q -v ON_ERROR_STOP=1 --single-transaction -f - -U postgres -d interpreters_e2e <<'SQL'
CREATE SEQUENCE public.ci_qa_rollback_fault_reached START WITH 1;
CREATE FUNCTION public.ci_qa_rollback_fault() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.application_id = 'ci-browser-application-own' AND NEW.event_type::text = 'ROLEPLAY_PASSED' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.roleplay_sessions s
      JOIN public.qa_scores q ON q.id=s.qa_score_id
      JOIN public.roleplay_bilingual_opening_reviews r ON r.session_id=s.id
      JOIN public.recruitment_candidates c ON c.id=s.recruitment_candidate_id
      JOIN public.recruitment_applications a ON a.candidate_id=c.id
      WHERE s.id='ci-browser-roleplay-own' AND s.status='EVALUATED'
        AND s.evaluator_id='ci-browser-qa-user' AND r.reviewer_id=s.evaluator_id
        AND q.total_score=86.5 AND c.result_roleplay=87
        AND a.id=NEW.application_id AND a.status='INTERVIEW_PENDING' AND a.version=2
    ) THEN
      RAISE EXCEPTION 'CI rollback precondition not reached';
    END IF;
    PERFORM nextval('public.ci_qa_rollback_fault_reached');
    RAISE EXCEPTION 'CI synthetic recruitment event failure';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER ci_qa_rollback_fault BEFORE INSERT ON public.recruitment_events
FOR EACH ROW EXECUTE FUNCTION public.ci_qa_rollback_fault();
SQL
[[ "$(query "SELECT is_called FROM public.ci_qa_rollback_fault_reached")" == f ]]
qa_control POST 2
wait_qa_phase 3
[[ "$(query "SELECT last_value::text || ':' || is_called::text FROM public.ci_qa_rollback_fault_reached")" == 1:true ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_sessions WHERE id='ci-browser-roleplay-own' AND status='SUBMITTED' AND evaluator_id IS NULL AND qa_score_id IS NULL AND review_started_at IS NULL AND evaluated_at IS NULL AND submitted_at IS NOT NULL AND current_scenario_index=1")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.qa_scores")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_opening_reviews")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_candidates WHERE id=910001 AND result_roleplay IS NULL")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-own' AND status='ROLEPLAY_REVIEW' AND \"currentStep\"='ROLEPLAY_REVIEW' AND version=1 AND last_actor_id='910001'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id IN ('ci-browser-application-own','ci-browser-application-other')")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id='ci-browser-application-own' AND event_type='ROLEPLAY_SUBMITTED'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-other' AND status='ROLEPLAY_PENDING' AND version=0")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.notifications WHERE title='Entrevista pendiente' OR title='Etapa de entrevista'")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.notifications")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_responses WHERE scenario_id='ci-browser-scenario-own' AND audio_status='READY' AND processed_audio_path='$processed_path' AND self_notes='CI synthetic assessment: review complete.'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_openings WHERE session_id='ci-browser-roleplay-own'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_access WHERE session_id='ci-browser-roleplay-own' AND used_at IS NOT NULL")" == 1 ]]
query "BEGIN; DROP TRIGGER ci_qa_rollback_fault ON public.recruitment_events; DROP FUNCTION public.ci_qa_rollback_fault(); DROP SEQUENCE public.ci_qa_rollback_fault_reached; COMMIT;"
[[ "$(query "SELECT to_regclass('public.ci_qa_rollback_fault_reached') IS NULL")" == t ]]
echo 'CI administrative QA rollback: fault reached after all tentative writes; no partial QA, interview event or notice; submitted audio preserved; trigger removed.'
qa_control POST 3
wait_qa_phase 4
# No command text or values: identify a failing assertion by its line only.
trap 'printf "CI administrative QA assertion failed at source line %s\n" "$LINENO" >&2' ERR
# Record only bounded synthetic counts/status, not form values or raw errors.
echo "CI administrative QA committed state: evaluated=$(query "SELECT count(*) FROM public.roleplay_sessions WHERE id='ci-browser-roleplay-own' AND status='EVALUATED'") scores=$(query "SELECT count(*) FROM public.qa_scores") rubrics=$(query "SELECT count(*) FROM public.roleplay_bilingual_opening_reviews") interview=$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-own' AND status='INTERVIEW_PENDING'")"
qa_winner="$(query "SELECT evaluator_id FROM public.roleplay_sessions WHERE id='ci-browser-roleplay-own' AND status='EVALUATED' AND evaluated_at IS NOT NULL AND review_started_at IS NOT NULL")"
case "$qa_winner" in
 ci-browser-qa-user) qa_auditor=ci-browser-qa@example.test ;;
 ci-browser-qa-other-user) qa_auditor=ci-browser-qa-other@example.test ;;
 *) echo 'CI administrative QA: invalid winning evaluator'; exit 1 ;;
esac
qa_id="$(query "SELECT qa_score_id FROM public.roleplay_sessions WHERE id='ci-browser-roleplay-own' AND status='EVALUATED' AND evaluator_id='$qa_winner' AND evaluated_at IS NOT NULL AND review_started_at IS NOT NULL")"
[[ "$qa_id" =~ ^[0-9]+$ ]]
[[ "$(query "SELECT count(*) FROM public.qa_scores WHERE id=$qa_id AND auditor='$qa_auditor' AND interpreter_id IS NULL AND protocol_score=8 AND interpretation_score=9 AND language_score=9 AND service_score=10 AND technical_score=8 AND total_score=86.5 AND critical_error=false AND comentarios='CI synthetic QA: independent clinical review.' AND accion_requerida='Ninguna'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.qa_scores")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_opening_reviews WHERE session_id='ci-browser-roleplay-own' AND reviewer_id='$qa_winner' AND english_intro AND NOT spanish_intro AND professional_role AND consecutive_guidance AND clarity AND notes='CI synthetic QA: independent opening review.'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_opening_reviews")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_candidates WHERE id=910001 AND result_roleplay=87")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-own' AND status='INTERVIEW_PENDING' AND \"currentStep\"='INTERVIEW' AND version=2 AND last_actor_id='$qa_winner'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id='ci-browser-application-own' AND event_type='ROLEPLAY_PASSED' AND from_status='ROLEPLAY_REVIEW' AND to_status='INTERVIEW_PENDING' AND actor_type='admin' AND actor_id='$qa_winner'")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id IN ('ci-browser-application-own','ci-browser-application-other')")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-other' AND status='ROLEPLAY_PENDING' AND version=0")" == 1 ]]
# The second admin was provisioned after submission; its real inbox
# reconciles the audited review milestone before the concurrent evaluation.
# Require the exact six authorized notices, including that recovery row.
assert_qa_notifications() {
 [[ "$(query "SELECT count(*) FROM public.notifications WHERE title='Roleplay pendiente de revisión' AND category='recruitment' AND link='/recruitment'")" == 2 ]]
 [[ "$(query "SELECT count(DISTINCT user_id) FROM public.notifications WHERE title='Roleplay pendiente de revisión' AND category='recruitment' AND link='/recruitment' AND user_id IN ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222')")" == 2 ]]
 [[ "$(query "SELECT count(*) FROM public.notifications WHERE user_id='33333333-3333-4333-8333-333333333333' AND title='Roleplay en revisión' AND category='recruitment' AND link='/candidate'")" == 1 ]]
 [[ "$(query "SELECT count(*) FROM public.notifications WHERE title='Entrevista pendiente' AND category='recruitment' AND link='/recruitment'")" == 2 ]]
 [[ "$(query "SELECT count(DISTINCT user_id) FROM public.notifications WHERE title='Entrevista pendiente' AND category='recruitment' AND link='/recruitment' AND user_id IN ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222')")" == 2 ]]
 [[ "$(query "SELECT count(*) FROM public.notifications WHERE user_id='33333333-3333-4333-8333-333333333333' AND title='Etapa de entrevista' AND category='recruitment' AND link='/candidate'")" == 1 ]]
 [[ "$(query "SELECT count(*) FROM public.notifications")" == 6 ]]
}
echo "CI administrative QA notification counts: total=$(query "SELECT count(*) FROM public.notifications") admin-interview=$(query "SELECT count(*) FROM public.notifications WHERE title='Entrevista pendiente' AND category='recruitment' AND link='/recruitment'") candidate-interview=$(query "SELECT count(*) FROM public.notifications WHERE user_id='33333333-3333-4333-8333-333333333333' AND title='Etapa de entrevista' AND category='recruitment' AND link='/candidate'")"
assert_qa_notifications
echo 'CI administrative QA notifications: exactly one review and interview notice for each synthetic admin and candidate.'
echo 'CI administrative QA race: one winning evaluator consistent across session, score, rubric and interview transition.'
trap - ERR
# Separate already-submitted legacy/exempt candidates. No reuse or reset
# of the evaluated required-opening session or the untouched foreign invite.
docker_local exec -i "$pg_name" psql -X -q -v ON_ERROR_STOP=1 --single-transaction -f - -U postgres -d interpreters_e2e <<'SQL'
INSERT INTO public.recruitment_candidates(id,name,email) VALUES
 (910003,'Synthetic Low Score','ci-browser-low@example.test'),
 (910004,'Synthetic Critical Error','ci-browser-critical@example.test');
INSERT INTO public.recruitment_applications(id,candidate_id,status,"currentStep",version,last_actor_id,last_activity_at,updated_at) VALUES
 ('ci-browser-application-low',910003,'ROLEPLAY_REVIEW','ROLEPLAY_REVIEW',1,'910003',now(),now()),
 ('ci-browser-application-critical',910004,'ROLEPLAY_REVIEW','ROLEPLAY_REVIEW',1,'910004',now(),now());
INSERT INTO public.recruitment_events(id,application_id,event_type,from_status,to_status,actor_type,actor_id) VALUES
 ('ci-browser-event-low','ci-browser-application-low','ROLEPLAY_SUBMITTED','ROLEPLAY_IN_PROGRESS','ROLEPLAY_REVIEW','candidate','910003'),
 ('ci-browser-event-critical','ci-browser-application-critical','ROLEPLAY_SUBMITTED','ROLEPLAY_IN_PROGRESS','ROLEPLAY_REVIEW','candidate','910004');
INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,base_audio_url,status,updated_at,requires_bilingual_opening,current_scenario_index,submitted_at) VALUES
 ('ci-browser-roleplay-low-score',910003,'https://kzbkygppplknynrwmtmf.supabase.co/__ci_synthetic__/base.wav','SUBMITTED',now(),false,1,now()),
 ('ci-browser-roleplay-critical',910004,'https://kzbkygppplknynrwmtmf.supabase.co/__ci_synthetic__/base.wav','SUBMITTED',now(),false,1,now());
INSERT INTO public.roleplay_scenarios(id,session_id,"order",title,base_audio_url,expected_keys) VALUES
 ('ci-browser-scenario-low','ci-browser-roleplay-low-score',0,'Synthetic low score','https://kzbkygppplknynrwmtmf.supabase.co/__ci_synthetic__/base.wav',ARRAY['ci-low']),
 ('ci-browser-scenario-critical','ci-browser-roleplay-critical',0,'Synthetic critical error','https://kzbkygppplknynrwmtmf.supabase.co/__ci_synthetic__/base.wav',ARRAY['ci-critical']);
INSERT INTO public.roleplay_responses(id,scenario_id,source_audio_url,audio_status,duration_sec,"selfScore",self_notes,submitted_at) VALUES
 ('ci-browser-response-low','ci-browser-scenario-low','https://kzbkygppplknynrwmtmf.supabase.co/__ci_synthetic__/base.wav','READY',2,'{"protocol":8,"interpretation":8,"language":8,"service":8,"technical":8,"criticalError":false}','CI synthetic legacy assessment',now()),
 ('ci-browser-response-critical','ci-browser-scenario-critical','https://kzbkygppplknynrwmtmf.supabase.co/__ci_synthetic__/base.wav','READY',2,'{"protocol":8,"interpretation":8,"language":8,"service":8,"technical":8,"criticalError":false}','CI synthetic legacy assessment',now());
SQL
qa_control POST 4
wait_qa_phase 5
[[ "$(query "SELECT count(*) FROM public.roleplay_sessions s JOIN public.qa_scores q ON q.id=s.qa_score_id JOIN public.recruitment_candidates c ON c.id=s.recruitment_candidate_id WHERE s.id='ci-browser-roleplay-low-score' AND s.status='EVALUATED' AND s.evaluator_id='ci-browser-qa-other-user' AND s.evaluated_at IS NOT NULL AND q.auditor='ci-browser-qa-other@example.test' AND q.protocol_score=5 AND q.interpretation_score=5 AND q.language_score=5 AND q.service_score=5 AND q.technical_score=5 AND q.total_score=50 AND q.critical_error=false AND q.accion_requerida='Advertencia / Coaching' AND q.comentarios='CI synthetic QA: below threshold.' AND c.result_roleplay=50")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_sessions s JOIN public.qa_scores q ON q.id=s.qa_score_id JOIN public.recruitment_candidates c ON c.id=s.recruitment_candidate_id WHERE s.id='ci-browser-roleplay-critical' AND s.status='EVALUATED' AND s.evaluator_id='ci-browser-qa-other-user' AND s.evaluated_at IS NOT NULL AND q.auditor='ci-browser-qa-other@example.test' AND q.protocol_score=10 AND q.interpretation_score=10 AND q.language_score=10 AND q.service_score=10 AND q.technical_score=10 AND q.total_score=0 AND q.critical_error=true AND q.accion_requerida='Advertencia / Coaching' AND q.comentarios='CI synthetic QA: critical error.' AND c.result_roleplay=0")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE (id='ci-browser-application-low' AND last_actor_id='910003' OR id='ci-browser-application-critical' AND last_actor_id='910004') AND status='ROLEPLAY_REVIEW' AND \"currentStep\"='ROLEPLAY_REVIEW' AND version=1 AND rejection_reason IS NULL")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id IN ('ci-browser-application-low','ci-browser-application-critical')")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id IN ('ci-browser-application-low','ci-browser-application-critical') AND event_type='ROLEPLAY_SUBMITTED'")" == 2 ]]
[[ "$(query "SELECT count(*) FROM public.qa_scores")" == 3 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_opening_reviews")" == 1 ]]
assert_qa_notifications
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-own' AND status='INTERVIEW_PENDING' AND version=2")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id='ci-browser-application-other' AND status='ROLEPLAY_PENDING' AND version=0")" == 1 ]]
echo 'CI administrative QA nonpassing: scores 50 and 0, critical flag preserved, both applications unchanged in review, no new interview notices or events.'
qa_control POST 5
wait "$browser_pid"
browser_pid=""
nonpassing_qa_ids="$(query "SELECT string_agg(qa_score_id::text,',' ORDER BY qa_score_id) FROM public.roleplay_sessions WHERE id IN ('ci-browser-roleplay-low-score','ci-browser-roleplay-critical')")"
[[ "$nonpassing_qa_ids" =~ ^[0-9]+,[0-9]+$ ]]
query "BEGIN; DELETE FROM public.roleplay_sessions WHERE id IN ('ci-browser-roleplay-own','ci-browser-roleplay-foreign','ci-browser-roleplay-low-score','ci-browser-roleplay-critical'); DELETE FROM public.qa_scores WHERE id IN ($qa_id,$nonpassing_qa_ids); DELETE FROM public.recruitment_candidates WHERE id IN (910001,910002,910003,910004); DELETE FROM public.notifications WHERE user_id IN ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'); DELETE FROM public.user_profiles WHERE id IN ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'); DELETE FROM public.rbac_users WHERE id IN ('ci-browser-user','ci-browser-candidate-user','ci-browser-qa-user','ci-browser-qa-other-user'); COMMIT;"
[[ "$(query "SELECT count(*) FROM public.qa_scores")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_opening_reviews")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.user_profiles")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.notifications")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_candidates WHERE id IN (910001,910002,910003,910004)")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_applications WHERE id IN ('ci-browser-application-own','ci-browser-application-other','ci-browser-application-low','ci-browser-application-critical')")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.recruitment_events WHERE application_id IN ('ci-browser-application-own','ci-browser-application-other','ci-browser-application-low','ci-browser-application-critical')")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_access WHERE id IN ('ci-browser-access-own','ci-browser-access-foreign')")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_openings")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_bilingual_opening_reservations")" == 0 ]]
echo 'CI roleplay entry: own audio READY, assessment and QA persisted, submission and interview events verified; foreign invitation unchanged; fixtures removed.'
[[ "$(query "SELECT count(*) FROM public.rbac_users")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.user_profiles")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.notifications")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.qa_scores")" == 0 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_audio_jobs")" == 1 ]]
[[ "$(query "SELECT count(*) FROM public.roleplay_responses WHERE scenario_id='ci-browser-scenario-own'")" == 0 ]]
[[ "$(query "SELECT status::text FROM public.roleplay_audio_jobs WHERE id='ci-job'")" == COMPLETED ]]
echo 'CI private browser: synthetic account cleanup and prior audio state preserved.'

