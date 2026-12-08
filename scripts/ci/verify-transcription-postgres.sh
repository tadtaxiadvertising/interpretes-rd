#!/usr/bin/env bash
set -euo pipefail
: "${POSTGRES_CONTAINER:?Expected isolated PostgreSQL service container}"
psql_ci() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d transcription_test "$@"
}
psql_ci <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
SQL
for migration in transcription-quota-ledger transcription-jobs transcription-credential-vault transcription-credential-selection transcription-text-quota transcription-fragments transcription-studio-sources transcription-studio-source-release transcription-studio-batch-fence; do
  psql_ci --single-transaction -f - < "scripts/migrations/$migration.sql"
done
# Verify rerun safety; never invoke a production connection.
for migration in transcription-quota-ledger transcription-jobs transcription-credential-vault transcription-credential-selection transcription-text-quota transcription-fragments transcription-studio-sources transcription-studio-source-release transcription-studio-batch-fence; do
  psql_ci --single-transaction -f - < "scripts/migrations/$migration.sql"
done
psql_ci <<'SQL'
DO $check$
DECLARE
  role_name text;
  table_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_schema_privilege(role_name,'transcription_private','USAGE') THEN
      RAISE EXCEPTION 'Unexpected schema privilege: %',role_name;
    END IF;
    FOREACH table_name IN ARRAY ARRAY['quota_reservations','jobs','provider_credentials','provider_selection','text_quota_reservations','batches','fragments','studio_sources'] LOOP
      IF has_table_privilege(role_name,'transcription_private.'||table_name,'SELECT,INSERT,UPDATE,DELETE') THEN
        RAISE EXCEPTION 'Unexpected table privilege: %, %',role_name,table_name;
      END IF;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='transcription_private' AND c.relkind='r' AND c.relrowsecurity) <> 8 THEN
    RAISE EXCEPTION 'Expected eight RLS-enabled private tables';
  END IF;
END
$check$;
INSERT INTO transcription_private.jobs(id,source_kind,source_id,source_sha256)
VALUES ('11111111-1111-4111-8111-111111111111','roleplay_response','cmtest123',repeat('a',64));
DO $check$
BEGIN
  BEGIN
    INSERT INTO transcription_private.jobs(id,source_kind,source_id,source_sha256)
    VALUES ('22222222-2222-4222-8222-222222222222','roleplay_response','https://example.test/audio',repeat('a',64));
    RAISE EXCEPTION 'Invalid source accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO transcription_private.jobs(id,source_kind,source_id,source_sha256)
    VALUES ('22222222-2222-4222-8222-222222222222','roleplay_response','cmtest123',repeat('a',64));
    RAISE EXCEPTION 'Duplicate source accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE transcription_private.jobs SET status='PROCESSING';
    RAISE EXCEPTION 'Processing without lease accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE transcription_private.jobs SET status='COMPLETED';
    RAISE EXCEPTION 'Completion without result accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END
$check$;
UPDATE transcription_private.jobs
SET status='PROCESSING',lease_token='33333333-3333-4333-8333-333333333333',
    lease_until=statement_timestamp()+interval '5 minutes';
UPDATE transcription_private.jobs
SET status='COMPLETED',lease_token=NULL,lease_until=NULL,provider='groq',
    result='{"text":"synthetic fixture","segments":[]}'::jsonb;
INSERT INTO transcription_private.quota_reservations(provider,audio_seconds) VALUES ('groq',10);
INSERT INTO transcription_private.text_quota_reservations(model,estimated_tokens) VALUES ('openai/gpt-oss-20b',100);
INSERT INTO transcription_private.batches(id,source_kind,source_id,source_sha256,pcm_sha256,total_samples,chunk_count,language,model)
VALUES ('44444444-4444-4444-8444-444444444444','audio_studio','synthetic',repeat('a',64),repeat('b',64),960000,2,'auto','whisper-large-v3-turbo');
INSERT INTO transcription_private.fragments(batch_id,chunk_index,start_sample,end_sample)
VALUES ('44444444-4444-4444-8444-444444444444',0,0,480000),
       ('44444444-4444-4444-8444-444444444444',1,480000,960000);
UPDATE transcription_private.fragments SET status='PROCESSING',lease_token='55555555-5555-4555-8555-555555555555',
  lease_until=statement_timestamp()+interval '5 minutes' WHERE chunk_index=0;
DO $check$
BEGIN
  BEGIN
    UPDATE transcription_private.fragments SET status='PROCESSING',lease_token='66666666-6666-4666-8666-666666666666',
      lease_until=statement_timestamp()+interval '5 minutes' WHERE chunk_index=1;
    RAISE EXCEPTION 'Second simultaneous fragment accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE transcription_private.fragments SET status='COMPLETED',lease_token=NULL,lease_until=NULL WHERE chunk_index=0;
    RAISE EXCEPTION 'Fragment completion without result accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END
$check$;
UPDATE transcription_private.fragments SET status='COMPLETED',provider='groq',
  result='{"text":"synthetic fixture","segments":[]}'::jsonb,lease_token=NULL,lease_until=NULL WHERE chunk_index=0;
UPDATE transcription_private.fragments SET status='PROCESSING',lease_token='66666666-6666-4666-8666-666666666666',
  lease_until=statement_timestamp()-interval '1 second' WHERE chunk_index=1;
UPDATE transcription_private.fragments SET status='REVIEW_REQUIRED',lease_token=NULL,lease_until=NULL
  WHERE status='PROCESSING' AND lease_until<=statement_timestamp();
DO $check$
BEGIN
  IF (SELECT count(*) FROM transcription_private.fragments WHERE status='COMPLETED')<>1
    OR (SELECT count(*) FROM transcription_private.fragments WHERE status='REVIEW_REQUIRED')<>1 THEN
    RAISE EXCEPTION 'Unexpected fragment recovery state';
  END IF;
END
$check$;
INSERT INTO transcription_private.studio_sources(id,owner_id,format,byte_count,sha256,synthetic_confirmed,status,expires_at)
VALUES ('77777777-7777-4777-8777-777777777777','admin-fixture','wav',4,repeat('c',64),true,'READY',statement_timestamp()+interval '1 hour');
DO $check$
BEGIN
  BEGIN
    INSERT INTO transcription_private.studio_sources(id,owner_id,format,byte_count,sha256,synthetic_confirmed,expires_at)
    VALUES ('88888888-8888-4888-8888-888888888888','admin-fixture','wav',4,repeat('c',64),false,statement_timestamp()+interval '1 hour');
    RAISE EXCEPTION 'Non-synthetic source accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE transcription_private.studio_sources SET expires_at=created_at+interval '25 hours';
    RAISE EXCEPTION 'Excess retention accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT count(*) FROM transcription_private.studio_sources WHERE owner_id='other-admin')<>0 THEN
    RAISE EXCEPTION 'Unexpected fixture owner';
  END IF;
END
$check$;
DO $check$
BEGIN
  BEGIN
    UPDATE transcription_private.studio_sources SET released_at=statement_timestamp()+interval '2 hours';
    RAISE EXCEPTION 'Released active source accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END
$check$;
UPDATE transcription_private.studio_sources SET status='REVOKED',released_at=expires_at+interval '24 hours';
DO $check$
BEGIN
  IF (SELECT count(*) FROM transcription_private.studio_sources WHERE released_at IS NULL)<>0 THEN
    RAISE EXCEPTION 'Verified tombstone still counts as reserved';
  END IF;
  BEGIN
    INSERT INTO transcription_private.studio_sources(id,owner_id,format,byte_count,sha256,synthetic_confirmed,expires_at)
    VALUES ('77777777-7777-4777-8777-777777777777','admin-fixture','wav',4,repeat('c',64),true,statement_timestamp()+interval '1 hour');
    RAISE EXCEPTION 'Reused retired identifier';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END
$check$;
DO $check$
BEGIN
  BEGIN
    INSERT INTO transcription_private.batches(id,source_kind,source_id,source_sha256,pcm_sha256,total_samples,chunk_count,language,model)
    VALUES ('99999999-9999-4999-8999-999999999999','audio_studio','synthetic',repeat('a',64),repeat('b',64),960000,2,'es','whisper-large-v3');
    RAISE EXCEPTION 'Second batch for immutable Studio source accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END
$check$;
SQL
echo 'Transcription migration and privilege checks passed.'

# Exercise the actual migrated credential and selection tables with synthetic
# revisions only. This does not rotate a real token or invoke a provider.
(
  set -euo pipefail
  [[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
  db() {
    docker exec -i -e "PGAPPNAME=${APP_NAME:-groq-rotation-observer}" "$POSTGRES_CONTAINER" \
      psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d transcription_test "$@"
  }
  [[ "$(db -c 'SELECT current_database()')" == transcription_test ]]
  [[ "$(db -c 'SELECT NOT EXISTS(SELECT 1 FROM transcription_private.provider_credentials) AND NOT EXISTS(SELECT 1 FROM transcription_private.provider_selection)')" == t ]]
  # Keep the fixture data available for the subsequent Studio E2E, unchanged.
  snapshot() {
    db -c "SELECT md5(COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY to_jsonb(q)::text)::text FROM transcription_private.quota_reservations q),'[]') || COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY to_jsonb(q)::text)::text FROM transcription_private.text_quota_reservations q),'[]') || COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY to_jsonb(q)::text)::text FROM transcription_private.jobs q),'[]') || COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY to_jsonb(q)::text)::text FROM transcription_private.batches q),'[]') || COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY to_jsonb(q)::text)::text FROM transcription_private.fragments q),'[]'))"
  }
  before="$(snapshot)"
  old='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  new='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  # Mirror the existing selection CTE and conditional update. Values are
  # fixed fixtures; these strings are never populated from runtime secrets.
  select_sql="WITH current_credential AS (SELECT provider,revision FROM transcription_private.provider_credentials WHERE provider='groq' AND revision='$old'::uuid AND sealed_key='synthetic-old' FOR UPDATE), selected AS (INSERT INTO transcription_private.provider_selection(provider,credential_revision,verified_model) SELECT provider,revision,'whisper-large-v3-turbo' FROM current_credential ON CONFLICT(provider) DO UPDATE SET credential_revision=EXCLUDED.credential_revision,verified_model=EXCLUDED.verified_model,verified_at=statement_timestamp() WHERE transcription_private.provider_selection.credential_revision=EXCLUDED.credential_revision RETURNING 1) SELECT count(*) FROM selected"
  rotate_sql="WITH changed AS (UPDATE transcription_private.provider_credentials SET revision='$new'::uuid,sealed_key='synthetic-new' WHERE provider='groq' AND revision='$old'::uuid AND sealed_key='synthetic-old' RETURNING 1) SELECT count(*) FROM changed"
  invalidate_sql="DELETE FROM transcription_private.provider_selection WHERE provider='groq'"
  tmp="$(mktemp -d)"
  first_pid=''
  second_pid=''
  cleanup() {
    if [[ -n "$first_pid" ]]; then kill "$first_pid" 2>/dev/null || true; fi
    if [[ -n "$second_pid" ]]; then kill "$second_pid" 2>/dev/null || true; fi
    rm -rf -- "$tmp"
  }
  trap cleanup EXIT
  run_race() {
    local first="$1" finish="$2" expected_second="$3" final_revision="$4" final_selection="$5"
    db -c "DELETE FROM transcription_private.provider_selection; DELETE FROM transcription_private.provider_credentials; INSERT INTO transcription_private.provider_credentials(provider,revision,sealed_key) VALUES ('groq','$old','synthetic-old')" >/dev/null
    mkfifo "$tmp/commands"
    exec 3<>"$tmp/commands"
    (export APP_NAME=groq-rotation-first; db <"$tmp/commands" >"$tmp/first.log" 2>&1) &
    first_pid=$!
    printf '%s\n' "BEGIN ISOLATION LEVEL READ COMMITTED;" "SET LOCAL statement_timeout='20s';" "SET LOCAL idle_in_transaction_session_timeout='25s';" >&3
    if [[ "$first" == rotate ]]; then
      printf '%s\n' "$rotate_sql;" "$invalidate_sql;" >&3
    else
      printf '%s\n' "$select_sql;" >&3
    fi
    printf '%s\n' '\echo FIRST_READY' >&3
    local ready=false
    for ((i=0;i<100;i++)); do
      if grep -qx FIRST_READY "$tmp/first.log"; then ready=true; break; fi
      sleep .1
    done
    [[ "$ready" == true ]] && grep -qx 1 "$tmp/first.log"
    if [[ "$first" == rotate ]]; then
      (export APP_NAME=groq-rotation-second; printf '%s\n' "SET statement_timeout='20s';" "$select_sql;" | db >"$tmp/second.log" 2>&1) &
    else
      # Gate invalidation on the successful conditional update, exactly as
      # the application transaction does; both statements are atomic here.
      (export APP_NAME=groq-rotation-second; printf '%s\n' "BEGIN ISOLATION LEVEL READ COMMITTED;" "SET LOCAL statement_timeout='20s';" "$rotate_sql \\gset" '\if :count' "$invalidate_sql;" '\endif' 'SELECT :count;' 'COMMIT;' | db >"$tmp/second.log" 2>&1) &
    fi
    second_pid=$!
    local blocked=false
    for ((i=0;i<80;i++)); do
      if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity s JOIN pg_stat_activity f ON f.pid=ANY(pg_blocking_pids(s.pid)) WHERE s.application_name='groq-rotation-second' AND f.application_name='groq-rotation-first')")" == t ]]; then
        blocked=true; break
      fi
      sleep .1
    done
    [[ "$blocked" == true ]]
    printf '%s\n' "$finish;" '\q' >&3
    wait "$first_pid"; first_pid=''
    exec 3>&-
    wait "$second_pid"; second_pid=''
    [[ "$(cat "$tmp/second.log")" == "$expected_second" ]]
    [[ "$(db -c "SELECT count(*) FROM transcription_private.provider_credentials WHERE provider='groq' AND revision='$final_revision'::uuid AND sealed_key=CASE WHEN revision='$old'::uuid THEN 'synthetic-old' ELSE 'synthetic-new' END")" == 1 ]]
    [[ "$(db -c 'SELECT count(*) FROM transcription_private.provider_selection')" == "$final_selection" ]]
    [[ "$(db -c "SELECT count(*) FROM transcription_private.provider_selection s JOIN transcription_private.provider_credentials c ON c.provider=s.provider AND c.revision=s.credential_revision WHERE s.verified_model='whisper-large-v3-turbo'")" == "$final_selection" ]]
    rm -f "$tmp/commands" "$tmp/first.log" "$tmp/second.log"
  }
  run_race rotate COMMIT 0 "$new" 0
  run_race rotate ROLLBACK 1 "$old" 1
  run_race select COMMIT 1 "$new" 0
  # A stale rotation must not erase an independently verified selection.
  db -c "INSERT INTO transcription_private.provider_selection(provider,credential_revision,verified_model) VALUES ('groq','$new','whisper-large-v3-turbo')" >/dev/null
  [[ "$(db -c "$rotate_sql")" == 0 ]]
  [[ "$(db -c "SELECT count(*) FROM transcription_private.provider_selection WHERE credential_revision='$new'::uuid")" == 1 ]]
  db -c "DELETE FROM transcription_private.provider_selection; DELETE FROM transcription_private.provider_credentials" >/dev/null
  [[ "$(snapshot)" == "$before" ]]
  echo 'Synthetic Groq rotation/selection commit and rollback races, stale CAS and ledger preservation verified.'
)
