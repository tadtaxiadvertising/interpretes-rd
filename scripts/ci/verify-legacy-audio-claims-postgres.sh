#!/usr/bin/env bash
# Disposable PostgreSQL rehearsal only; no production migration or network I/O.
set -euo pipefail
[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
: "${POSTGRES_CONTAINER:?Dedicated CI service container required}"
db() {
  docker exec -i -e "PGAPPNAME=${CLAIM_APP:-legacy-claim-observer}" "$POSTGRES_CONTAINER" \
    psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d roleplay_topics_test "$@"
}
[[ "$(db -c "SELECT current_database()='roleplay_topics_test' AND to_regnamespace('fixture_legacy_claim') IS NULL AND to_regclass('public.roleplay_library_topics') IS NOT NULL AND to_regclass('public.roleplay_library_archives') IS NOT NULL")" == t ]]
db <<'SQL'
CREATE SCHEMA fixture_legacy_claim;
REVOKE ALL ON SCHEMA fixture_legacy_claim FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE fixture_legacy_claim.claims (
  request_id uuid PRIMARY KEY,
  actor text COLLATE "C" NOT NULL CHECK (length(actor) BETWEEN 1 AND 256),
  origin text COLLATE "C" NOT NULL CHECK (origin='https://fixture.example.invalid'),
  source_path text COLLATE "C" NOT NULL CHECK (source_path ~ '^base/[A-Za-z0-9._/-]+$'),
  destination_path text COLLATE "C" NOT NULL CHECK (destination_path ~ '^base/[A-Za-z0-9._/-]+$'),
  mime text COLLATE "C" NOT NULL CHECK (mime IN ('audio/mpeg','audio/wav','audio/webm','audio/mp4')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 15728640),
  sha256 text COLLATE "C" NOT NULL CHECK (length(sha256)=64 AND sha256 ~ '^[0-9a-f]{64}$'),
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(origin,source_path),
  UNIQUE(origin,destination_path)
);
ALTER TABLE fixture_legacy_claim.claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON fixture_legacy_claim.claims FROM PUBLIC,anon,authenticated,service_role;
-- These fixture-only barriers prevent accidental recycling of a claim.
CREATE FUNCTION fixture_legacy_claim.no_recycle() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'Fixture claim is immutable' USING ERRCODE='55000'; END;
$$;
CREATE TRIGGER claim_immutable BEFORE UPDATE OR DELETE ON fixture_legacy_claim.claims
FOR EACH ROW EXECUTE FUNCTION fixture_legacy_claim.no_recycle();
CREATE TRIGGER claim_no_truncate BEFORE TRUNCATE ON fixture_legacy_claim.claims
FOR EACH STATEMENT EXECUTE FUNCTION fixture_legacy_claim.no_recycle();
-- Models a trusted adapter's decision only. The caller must wait for commit
-- acknowledgement before treating WON as permission to attempt a write.
CREATE FUNCTION fixture_legacy_claim.acquire(
  p_request uuid,p_actor text,p_origin text,p_source text,p_destination text,
  p_mime text,p_size integer,p_digest text
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path=pg_catalog AS $$
DECLARE changed integer;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Requires fresh READ COMMITTED snapshots';
  END IF;
  INSERT INTO fixture_legacy_claim.claims(request_id,actor,origin,source_path,destination_path,mime,size_bytes,sha256)
  VALUES(p_request,p_actor,p_origin,p_source,p_destination,p_mime,p_size,p_digest)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed=1 THEN RETURN 'WON'; END IF;
  -- A distinct statement in this VOLATILE function observes a committed
  -- winner even when INSERT waited for another transaction's unique index.
  IF EXISTS(SELECT 1 FROM fixture_legacy_claim.claims c
    WHERE c.request_id=p_request AND c.actor=p_actor COLLATE "C"
      AND c.origin=p_origin COLLATE "C" AND c.source_path=p_source COLLATE "C"
      AND c.destination_path=p_destination COLLATE "C" AND c.mime=p_mime COLLATE "C"
      AND c.size_bytes=p_size AND c.sha256=p_digest COLLATE "C")
  THEN RETURN 'EXISTING'; END IF;
  RETURN 'REJECTED';
END;
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA fixture_legacy_claim FROM PUBLIC,anon,authenticated,service_role;
-- Convenience wrapper for synthetic cases; not a deployable validation API.
CREATE FUNCTION fixture_legacy_claim.attempt(slot integer, request_slot integer,
  source_slot integer, actor_name text DEFAULT 'fixture-admin',
  digest_char text DEFAULT 'a', byte_count integer DEFAULT 16, media text DEFAULT 'audio/mpeg')
RETURNS text LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT fixture_legacy_claim.acquire(
    ('123e4567-e89b-42d3-a456-'||lpad(request_slot::text,12,'0'))::uuid,
    actor_name,'https://fixture.example.invalid','base/source-'||source_slot||'.mp3',
    'base/123e4567-e89b-42d3-a456-426614174000/'||slot||'.mp3',
    media,byte_count,repeat(digest_char,64));
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA fixture_legacy_claim FROM PUBLIC,anon,authenticated,service_role;
DO $$
DECLARE r text;
BEGIN
  IF fixture_legacy_claim.attempt(0,1,0)<>'WON'
    OR fixture_legacy_claim.attempt(0,1,0)<>'EXISTING'
    OR fixture_legacy_claim.attempt(0,2,1)<>'REJECTED'
    OR fixture_legacy_claim.attempt(1,3,0)<>'REJECTED'
    OR fixture_legacy_claim.attempt(1,1,1)<>'REJECTED'
    OR fixture_legacy_claim.attempt(0,1,0,'other-admin')<>'REJECTED'
    OR fixture_legacy_claim.attempt(0,1,0,'fixture-admin','b')<>'REJECTED'
    OR fixture_legacy_claim.attempt(0,1,0,'fixture-admin','a',17)<>'REJECTED'
    OR fixture_legacy_claim.attempt(0,1,0,'fixture-admin','a',16,'audio/wav')<>'REJECTED'
  THEN RAISE EXCEPTION 'Sequential claim identity failed'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_schema_privilege(r,'fixture_legacy_claim','USAGE')
      OR has_table_privilege(r,'fixture_legacy_claim.claims','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_function_privilege(r,'fixture_legacy_claim.acquire(uuid,text,text,text,text,text,integer,text)','EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected external claim privilege'; END IF;
  END LOOP;
  BEGIN UPDATE fixture_legacy_claim.claims SET actor='changed'; RAISE EXCEPTION 'Update permitted';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  BEGIN DELETE FROM fixture_legacy_claim.claims; RAISE EXCEPTION 'Delete permitted';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  BEGIN TRUNCATE fixture_legacy_claim.claims; RAISE EXCEPTION 'Truncate permitted';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END $$;
SQL
# Reconnect and verify a previously committed reservation remains exact.
[[ "$(db -c 'SELECT fixture_legacy_claim.attempt(0,1,0)')" == EXISTING ]]
tmp="$(mktemp -d)"
first_pid=''
second_pid=''
cleanup() {
  if [[ -n "$first_pid" ]]; then kill "$first_pid" 2>/dev/null || true; fi
  if [[ -n "$second_pid" ]]; then kill "$second_pid" 2>/dev/null || true; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
race() {
  local slot="$1" first_request="$2" second_request="$3" second_source="$4" finish="$5" expected="$6" winner="$7"
  mkfifo "$tmp/commands"
  exec 3<>"$tmp/commands"
  (export CLAIM_APP=legacy-claim-first; db <"$tmp/commands" >"$tmp/first.log" 2>&1) &
  first_pid=$!
  printf '%s\n' "BEGIN ISOLATION LEVEL READ COMMITTED;" \
    "SET LOCAL statement_timeout='20s';" "SET LOCAL idle_in_transaction_session_timeout='25s';" \
    "SELECT fixture_legacy_claim.attempt($slot,$first_request,$slot);" '\echo FIRST_READY' >&3
  local ready=false
  for ((i=0;i<100;i++)); do
    if grep -qx FIRST_READY "$tmp/first.log"; then ready=true; break; fi
    sleep .1
  done
  [[ "$ready" == true ]]
  grep -qx WON "$tmp/first.log"
  (export CLAIM_APP=legacy-claim-second; db >"$tmp/second.log" 2>&1 <<SQL
SET statement_timeout='20s';
SELECT fixture_legacy_claim.attempt($slot,$second_request,$second_source);
SQL
  ) &
  second_pid=$!
  local blocked=false
  for ((i=0;i<80;i++)); do
    if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity s JOIN pg_stat_activity f ON f.pid=ANY(pg_blocking_pids(s.pid)) WHERE s.application_name='legacy-claim-second' AND f.application_name='legacy-claim-first')")" == t ]]; then
      blocked=true; break
    fi
    sleep .1
  done
  [[ "$blocked" == true ]]
  printf '%s\n' "$finish;" '\q' >&3
  wait "$first_pid"; first_pid=''
  exec 3>&-
  wait "$second_pid"; second_pid=''
  [[ "$(cat "$tmp/second.log")" == "$expected" ]]
  [[ "$(db -c "SELECT count(*) FROM fixture_legacy_claim.claims WHERE destination_path='base/123e4567-e89b-42d3-a456-426614174000/$slot.mp3' AND request_id=('123e4567-e89b-42d3-a456-'||lpad('$winner',12,'0'))::uuid")" == 1 ]]
  rm -f "$tmp/commands" "$tmp/first.log" "$tmp/second.log"
}
race 2 10 10 2 COMMIT EXISTING 10
race 3 20 21 13 COMMIT REJECTED 20
race 4 30 31 14 ROLLBACK WON 31
[[ "$(db -c 'SELECT count(*) FROM fixture_legacy_claim.claims')" == 4 ]]
[[ "$(db -c 'SELECT fixture_legacy_claim.attempt(4,31,14)')" == EXISTING ]]

# Reconciliation observations are distinct from permanent write claims.
# Fixture only: the trusted observer supplies independently verified evidence.
db <<'SQL'
CREATE TABLE fixture_legacy_claim.original_claims AS SELECT * FROM fixture_legacy_claim.claims;
CREATE TABLE fixture_legacy_claim.observations (
  observation_id uuid PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES fixture_legacy_claim.claims(request_id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK(version>0),
  observer text COLLATE "C" NOT NULL CHECK(length(observer) BETWEEN 1 AND 256),
  outcome text COLLATE "C" NOT NULL CHECK(outcome IN ('MATCHED','RECONCILIATION_REQUIRED')),
  observed_size integer,
  observed_digest text COLLATE "C",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(request_id,version),
  CHECK (
    (outcome='MATCHED' AND observed_size IS NOT NULL AND observed_size BETWEEN 1 AND 15728640
      AND observed_digest IS NOT NULL AND length(observed_digest)=64 AND observed_digest ~ '^[0-9a-f]{64}
db -c 'DROP SCHEMA fixture_legacy_claim CASCADE' >/dev/null 2>&1
echo 'Isolated legacy audio claims: exact replay, unique conflicts, immutability and commit/rollback races verified'
)
    OR (outcome='RECONCILIATION_REQUIRED' AND observed_size IS NULL AND observed_digest IS NULL)
  )
);
ALTER TABLE fixture_legacy_claim.observations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON fixture_legacy_claim.observations FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER observation_immutable BEFORE UPDATE OR DELETE ON fixture_legacy_claim.observations
FOR EACH ROW EXECUTE FUNCTION fixture_legacy_claim.no_recycle();
CREATE TRIGGER observation_no_truncate BEFORE TRUNCATE ON fixture_legacy_claim.observations
FOR EACH STATEMENT EXECUTE FUNCTION fixture_legacy_claim.no_recycle();

CREATE FUNCTION fixture_legacy_claim.record_observation(
  p_observation uuid,p_request uuid,p_expected_version integer,p_observer text,
  p_outcome text,p_size integer,p_digest text
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $
DECLARE parent fixture_legacy_claim.claims%ROWTYPE;
DECLARE latest integer;
DECLARE changed integer;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Requires READ COMMITTED';
  END IF;
  IF p_observation IS NULL OR p_request IS NULL OR p_expected_version IS NULL
    OR p_expected_version<0 OR p_expected_version>=2147483647
    OR p_observer IS NULL OR length(p_observer) NOT BETWEEN 1 AND 256
    OR p_outcome IS NULL OR p_outcome NOT IN ('MATCHED','RECONCILIATION_REQUIRED')
  THEN RETURN 'REJECTED'; END IF;
  SELECT * INTO parent FROM fixture_legacy_claim.claims WHERE request_id=p_request FOR UPDATE;
  IF NOT FOUND THEN RETURN 'REJECTED'; END IF;
  IF p_outcome='MATCHED' THEN
    IF p_size IS DISTINCT FROM parent.size_bytes OR p_digest COLLATE "C" IS DISTINCT FROM parent.sha256
    THEN RETURN 'REJECTED'; END IF;
  ELSIF p_size IS NOT NULL OR p_digest IS NOT NULL THEN RETURN 'REJECTED';
  END IF;
  -- A retry only acknowledges its exact historical observation; it is not
  -- the current status and never grants another write or activation.
  IF EXISTS(SELECT 1 FROM fixture_legacy_claim.observations
    WHERE observation_id=p_observation AND request_id=p_request AND version=p_expected_version+1
      AND observer=p_observer COLLATE "C" AND outcome=p_outcome COLLATE "C"
      AND observed_size IS NOT DISTINCT FROM p_size
      AND observed_digest IS NOT DISTINCT FROM p_digest COLLATE "C")
  THEN RETURN 'EXISTING'; END IF;
  IF EXISTS(SELECT 1 FROM fixture_legacy_claim.observations WHERE observation_id=p_observation)
  THEN RETURN 'REJECTED'; END IF;
  SELECT coalesce(max(version),0) INTO latest FROM fixture_legacy_claim.observations WHERE request_id=p_request;
  IF latest<>p_expected_version THEN RETURN 'STALE'; END IF;
  INSERT INTO fixture_legacy_claim.observations(observation_id,request_id,version,observer,outcome,observed_size,observed_digest)
    VALUES(p_observation,p_request,p_expected_version+1,p_observer,p_outcome,p_size,p_digest)
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed=1 THEN RETURN 'RECORDED'; END IF;
  RETURN 'REJECTED';
END;
$;
CREATE FUNCTION fixture_legacy_claim.observe(obs integer,req integer,expected integer,matched boolean,
  digest_char text DEFAULT 'a',byte_count integer DEFAULT 16,actor_name text DEFAULT 'fixture-observer')
RETURNS text LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $
  SELECT fixture_legacy_claim.record_observation(
    ('223e4567-e89b-42d3-a456-'||lpad(obs::text,12,'0'))::uuid,
    ('123e4567-e89b-42d3-a456-'||lpad(req::text,12,'0'))::uuid,
    expected,actor_name,CASE WHEN matched THEN 'MATCHED' ELSE 'RECONCILIATION_REQUIRED' END,
    CASE WHEN matched THEN byte_count END,CASE WHEN matched THEN repeat(digest_char,64) END);
$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA fixture_legacy_claim FROM PUBLIC,anon,authenticated,service_role;
DO $
DECLARE r text;
BEGIN
  IF fixture_legacy_claim.observe(1,999,0,true)<>'REJECTED'
    OR fixture_legacy_claim.observe(1,1,0,true,'b')<>'REJECTED'
    OR fixture_legacy_claim.observe(1,1,0,true,'a',17)<>'REJECTED'
    OR fixture_legacy_claim.observe(1,1,0,false)<>'RECORDED'
    OR fixture_legacy_claim.observe(2,1,0,true)<>'STALE'
    OR fixture_legacy_claim.observe(2,1,1,true)<>'RECORDED'
    OR fixture_legacy_claim.observe(1,1,0,false)<>'EXISTING'
    OR fixture_legacy_claim.observe(2,1,1,true,'a',16,'other-observer')<>'REJECTED'
    OR fixture_legacy_claim.observe(2,10,0,true)<>'REJECTED'
    OR fixture_legacy_claim.observe(3,1,2,false)<>'RECORDED'
    OR fixture_legacy_claim.observe(2,1,1,true)<>'EXISTING'
  THEN RAISE EXCEPTION 'Observation identity/version checks failed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM fixture_legacy_claim.observations
     WHERE request_id='123e4567-e89b-42d3-a456-000000000001' AND version=3
       AND outcome='RECONCILIATION_REQUIRED')
  THEN RAISE EXCEPTION 'Historical match masked later uncertainty'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(r,'fixture_legacy_claim.observations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_function_privilege(r,'fixture_legacy_claim.record_observation(uuid,uuid,integer,text,text,integer,text)','EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected observation privileges'; END IF;
  END LOOP;
  BEGIN UPDATE fixture_legacy_claim.observations SET observer='changed'; RAISE EXCEPTION 'Update allowed';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  BEGIN DELETE FROM fixture_legacy_claim.observations; RAISE EXCEPTION 'Delete allowed';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  BEGIN TRUNCATE fixture_legacy_claim.observations; RAISE EXCEPTION 'Truncate allowed';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END $;
SQL
observation_race() {
  local req="$1" first_obs="$2" second_obs="$3" finish="$4" expected="$5" outcome="$6"
  mkfifo "$tmp/commands"
  exec 3<>"$tmp/commands"
  (export CLAIM_APP=legacy-observation-first; db <"$tmp/commands" >"$tmp/first.log" 2>&1) &
  first_pid=$!
  printf '%s\n' "BEGIN ISOLATION LEVEL READ COMMITTED;" \
    "SET LOCAL statement_timeout='20s';" "SET LOCAL idle_in_transaction_session_timeout='25s';" \
    "SELECT fixture_legacy_claim.observe($first_obs,$req,0,true);" '\echo FIRST_READY' >&3
  local ready=false
  for ((i=0;i<100;i++)); do
    if grep -qx FIRST_READY "$tmp/first.log"; then ready=true; break; fi
    sleep .1
  done
  [[ "$ready" == true ]]
  grep -qx RECORDED "$tmp/first.log"
  (export CLAIM_APP=legacy-observation-second; db >"$tmp/second.log" 2>&1 <<SQL
SET statement_timeout='20s';
SELECT fixture_legacy_claim.observe($second_obs,$req,0,false);
SQL
  ) &
  second_pid=$!
  local blocked=false
  for ((i=0;i<80;i++)); do
    if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity s JOIN pg_stat_activity f ON f.pid=ANY(pg_blocking_pids(s.pid)) WHERE s.application_name='legacy-observation-second' AND f.application_name='legacy-observation-first')")" == t ]]; then
      blocked=true; break
    fi
    sleep .1
  done
  [[ "$blocked" == true ]]
  printf '%s\n' "$finish;" '\q' >&3
  wait "$first_pid"; first_pid=''
  exec 3>&-
  wait "$second_pid"; second_pid=''
  [[ "$(cat "$tmp/second.log")" == "$expected" ]]
  [[ "$(db -c "SELECT count(*) FROM fixture_legacy_claim.observations WHERE request_id=('123e4567-e89b-42d3-a456-'||lpad('$req',12,'0'))::uuid AND version=1 AND outcome='$outcome'")" == 1 ]]
  [[ "$(db -c "SELECT count(*) FROM fixture_legacy_claim.observations WHERE request_id=('123e4567-e89b-42d3-a456-'||lpad('$req',12,'0'))::uuid")" == 1 ]]
  rm -f "$tmp/commands" "$tmp/first.log" "$tmp/second.log"
}
observation_race 10 10 11 COMMIT STALE MATCHED
observation_race 20 20 21 ROLLBACK RECORDED RECONCILIATION_REQUIRED
# All observations leave original exclusive claims untouched.
db <<'SQL'
DO $ BEGIN
  IF (SELECT count(*) FROM fixture_legacy_claim.observations)<>5
    OR EXISTS(SELECT * FROM fixture_legacy_claim.claims EXCEPT ALL SELECT * FROM fixture_legacy_claim.original_claims)
    OR EXISTS(SELECT * FROM fixture_legacy_claim.original_claims EXCEPT ALL SELECT * FROM fixture_legacy_claim.claims)
  THEN RAISE EXCEPTION 'Reconciliation changed original claims or observation counts'; END IF;
END $;
SQL
[[ "$(db -c 'SELECT fixture_legacy_claim.attempt(0,1,0)')" == EXISTING ]]
echo 'Isolated observation journal: exact replay, stale version rejection, commit/rollback races and unchanged claims verified'

# Leave no fixture schema outside this disposable CI job.
db -c 'DROP SCHEMA fixture_legacy_claim CASCADE' >/dev/null 2>&1
echo 'Isolated legacy audio claims: exact replay, unique conflicts, immutability and commit/rollback races verified'
