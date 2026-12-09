#!/usr/bin/env bash
# Synthetic rehearsal only. Never run against a production database.
set -euo pipefail
[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
: "${POSTGRES_CONTAINER:?Dedicated CI service required}"
db() { docker exec -i "$POSTGRES_CONTAINER" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d roleplay_topics_test "$@"; }
[[ "$(db -c "SELECT current_database()='roleplay_topics_test' AND to_regnamespace('fixture_recovery') IS NULL AND to_regclass('public.roleplay_library_topics') IS NOT NULL")" == t ]]
db <<'SQL'
BEGIN;
CREATE SCHEMA fixture_recovery;
REVOKE ALL ON SCHEMA fixture_recovery FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE fixture_recovery.applications (
  candidate integer PRIMARY KEY, status text NOT NULL, version integer NOT NULL
);
CREATE TABLE fixture_recovery.sessions (
  id text PRIMARY KEY, candidate integer NOT NULL REFERENCES fixture_recovery.applications,
  status text NOT NULL, progress integer NOT NULL, updated_revision integer NOT NULL,
  has_session_audio boolean NOT NULL DEFAULT false, has_qa boolean NOT NULL DEFAULT false,
  opening_state text NOT NULL DEFAULT 'NONE'
);
CREATE TABLE fixture_recovery.scenarios (
  session_id text NOT NULL REFERENCES fixture_recovery.sessions, ordinal integer NOT NULL,
  audio text NOT NULL, PRIMARY KEY(session_id,ordinal)
);
CREATE TABLE fixture_recovery.access (
  session_id text PRIMARY KEY REFERENCES fixture_recovery.sessions,
  validated boolean NOT NULL, started boolean NOT NULL, consumed boolean NOT NULL, expired boolean NOT NULL
);
CREATE TABLE fixture_recovery.responses (
  session_id text NOT NULL REFERENCES fixture_recovery.sessions
);
CREATE TABLE fixture_recovery.jobs (
  session_id text NOT NULL REFERENCES fixture_recovery.sessions
);
CREATE TABLE fixture_recovery.events (
  request_id uuid PRIMARY KEY, candidate integer NOT NULL REFERENCES fixture_recovery.applications,
  session_id text NOT NULL REFERENCES fixture_recovery.sessions,
  actor text NOT NULL CHECK(actor <> 'fixture-reject-event'),
  prior_version integer NOT NULL, next_version integer NOT NULL,
  validated_ack boolean NOT NULL, reason text COLLATE "C" NOT NULL,
  prior_session_revision integer NOT NULL, next_session_revision integer NOT NULL,
  CHECK(next_version=prior_version+1),
  CHECK(next_session_revision=prior_session_revision+1),
  UNIQUE(session_id)

);
ALTER TABLE fixture_recovery.events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA fixture_recovery FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION fixture_recovery.immutable_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
BEGIN RAISE EXCEPTION 'Recovery receipt is immutable' USING ERRCODE='55000'; END;
$fn$;
CREATE TRIGGER immutable_recovery_receipt BEFORE UPDATE OR DELETE ON fixture_recovery.events
FOR EACH ROW EXECUTE FUNCTION fixture_recovery.immutable_receipt();
CREATE TRIGGER no_receipt_truncate BEFORE TRUNCATE ON fixture_recovery.events
FOR EACH STATEMENT EXECUTE FUNCTION fixture_recovery.immutable_receipt();
-- This is NOT a deployable API. It models a future trusted admin transaction
-- with immutable fixture revisions, cooperative writers and known opening state.
CREATE FUNCTION fixture_recovery.recover(
  p_request uuid,p_candidate integer,p_session text,p_version integer,
  p_session_revision integer,p_actor text,p_ack boolean,p_reason text
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
  a fixture_recovery.applications%ROWTYPE;
  s fixture_recovery.sessions%ROWTYPE;
  x fixture_recovery.access%ROWTYPE;
  affected integer;
  receipt fixture_recovery.events%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Requires READ COMMITTED';
  END IF;
  IF p_request IS NULL OR p_candidate IS NULL OR p_candidate<1 OR p_session IS NULL
    OR p_version IS NULL OR p_version<0 OR p_version>=2147483647
    OR p_session_revision IS NULL OR p_session_revision<0 OR p_session_revision>=2147483647
    OR p_actor IS NULL OR length(p_actor) NOT BETWEEN 1 AND 256
    OR p_ack IS DISTINCT FROM true OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 10 AND 1000
  THEN RETURN 'REJECTED'; END IF;
  -- Serialize request identity globally before the recipient lock. Only the
  -- recovery operation takes this request lock; assignments take recipient only.
  PERFORM pg_advisory_xact_lock(hashtextextended('roleplay:recovery-request:'||p_request::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('roleplay:candidate:'||p_candidate,0));
  SELECT * INTO receipt FROM fixture_recovery.events WHERE request_id=p_request;
  IF FOUND THEN
    IF receipt.candidate=p_candidate AND receipt.session_id COLLATE "C"=p_session COLLATE "C"
      AND receipt.actor COLLATE "C"=p_actor COLLATE "C" AND receipt.prior_version=p_version
      AND receipt.prior_session_revision=p_session_revision
      AND receipt.validated_ack=p_ack AND receipt.reason=p_reason COLLATE "C"
    THEN RETURN 'EXISTING'; END IF;
    RETURN 'REJECTED';
  END IF;
  SELECT * INTO a FROM fixture_recovery.applications WHERE candidate=p_candidate FOR UPDATE;
  IF NOT FOUND OR a.status<>'ROLEPLAY_IN_PROGRESS' OR a.version<>p_version THEN RETURN 'STALE'; END IF;
  SELECT * INTO s FROM fixture_recovery.sessions WHERE id=p_session FOR UPDATE;
  IF NOT FOUND OR s.candidate<>p_candidate OR s.status<>'STARTED'
    OR s.updated_revision<>p_session_revision THEN RETURN 'STALE'; END IF;
  SELECT * INTO x FROM fixture_recovery.access WHERE session_id=p_session FOR UPDATE;
  IF NOT FOUND OR NOT x.validated OR x.started OR x.consumed OR NOT x.expired
    OR s.progress<>0 OR s.has_session_audio OR s.has_qa OR s.opening_state<>'NONE'
    OR NOT EXISTS(SELECT 1 FROM fixture_recovery.scenarios WHERE session_id=p_session)
    OR EXISTS(SELECT 1 FROM fixture_recovery.scenarios WHERE session_id=p_session AND btrim(audio)<>'')
    OR EXISTS(SELECT 1 FROM fixture_recovery.responses WHERE session_id=p_session)
    OR EXISTS(SELECT 1 FROM fixture_recovery.jobs WHERE session_id=p_session)
    OR EXISTS(SELECT 1 FROM fixture_recovery.sessions WHERE candidate=p_candidate AND id<>p_session AND status NOT IN ('CANCELLED','EXPIRED'))
  THEN RETURN 'REVIEW_REQUIRED'; END IF;
  UPDATE fixture_recovery.sessions SET status='CANCELLED',updated_revision=updated_revision+1
    WHERE id=p_session AND candidate=p_candidate AND status='STARTED' AND updated_revision=p_session_revision;
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected<>1 THEN RAISE EXCEPTION 'Session CAS failed'; END IF;
  UPDATE fixture_recovery.applications SET status='ROLEPLAY_PENDING',version=version+1
    WHERE candidate=p_candidate AND status='ROLEPLAY_IN_PROGRESS' AND version=p_version;
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected<>1 THEN RAISE EXCEPTION 'Application CAS failed'; END IF;
  INSERT INTO fixture_recovery.events(request_id,candidate,session_id,actor,prior_version,next_version,
    validated_ack,reason,prior_session_revision,next_session_revision)
    VALUES(p_request,p_candidate,p_session,p_actor,p_version,p_version+1,p_ack,p_reason,p_session_revision,p_session_revision+1);
  RETURN 'RECORDED';
END;
$fn$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA fixture_recovery FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO fixture_recovery.applications VALUES(1,'ROLEPLAY_IN_PROGRESS',7),(2,'ROLEPLAY_IN_PROGRESS',7),(3,'ROLEPLAY_IN_PROGRESS',7);
INSERT INTO fixture_recovery.sessions(id,candidate,status,progress,updated_revision)
VALUES('fixture-1',1,'STARTED',0,9),('fixture-2',2,'STARTED',0,9),('fixture-3',3,'STARTED',0,9);
INSERT INTO fixture_recovery.scenarios VALUES('fixture-1',0,''),('fixture-2',0,''),('fixture-3',0,'');
INSERT INTO fixture_recovery.access VALUES('fixture-1',true,false,false,true),('fixture-2',true,false,false,true),('fixture-3',true,false,false,true);
CREATE TABLE fixture_recovery.original_scenarios AS SELECT * FROM fixture_recovery.scenarios;
CREATE TABLE fixture_recovery.original_access AS SELECT * FROM fixture_recovery.access;
DO $test$
DECLARE
  id1 uuid := '123e4567-e89b-42d3-a456-426614174001';
  id2 uuid := '123e4567-e89b-42d3-a456-426614174002';
  reason text := 'Synthetic incomplete exercise reviewed';
BEGIN
  IF fixture_recovery.recover(id1,1,'fixture-1',6,9,'fixture-admin',true,reason)<>'STALE'
    OR fixture_recovery.recover(id1,1,'fixture-1',7,8,'fixture-admin',true,reason)<>'STALE'
    OR fixture_recovery.recover(id1,1,'fixture-2',7,9,'fixture-admin',true,reason)<>'STALE'
    OR fixture_recovery.recover(id1,1,'fixture-1',7,9,'fixture-admin',false,reason)<>'REJECTED'
  THEN RAISE EXCEPTION 'Missing version, owner or explicit acknowledgement guard'; END IF;
  INSERT INTO fixture_recovery.responses VALUES('fixture-3');
  IF fixture_recovery.recover(id2,3,'fixture-3',7,9,'fixture-admin',true,reason)<>'REVIEW_REQUIRED'
  THEN RAISE EXCEPTION 'Response history ignored'; END IF;
  DELETE FROM fixture_recovery.responses WHERE session_id='fixture-3';
  INSERT INTO fixture_recovery.jobs VALUES('fixture-3');
  IF fixture_recovery.recover(id2,3,'fixture-3',7,9,'fixture-admin',true,reason)<>'REVIEW_REQUIRED'
  THEN RAISE EXCEPTION 'Job history ignored'; END IF;
  DELETE FROM fixture_recovery.jobs WHERE session_id='fixture-3';
  UPDATE fixture_recovery.sessions SET opening_state='UNKNOWN' WHERE id='fixture-3';
  IF fixture_recovery.recover(id2,3,'fixture-3',7,9,'fixture-admin',true,reason)<>'REVIEW_REQUIRED'
  THEN RAISE EXCEPTION 'Unknown opening state ignored'; END IF;
  UPDATE fixture_recovery.sessions SET opening_state='NONE' WHERE id='fixture-3';
  INSERT INTO fixture_recovery.sessions(id,candidate,status,progress,updated_revision) VALUES('competing',3,'INVITED',0,1);
  IF fixture_recovery.recover(id2,3,'fixture-3',7,9,'fixture-admin',true,reason)<>'REVIEW_REQUIRED'
  THEN RAISE EXCEPTION 'Competing attempt ignored'; END IF;
  DELETE FROM fixture_recovery.sessions WHERE id='competing';
  -- Force a failure AFTER both updates, at the event insert. The exception
  -- subtransaction must roll back the two changes, not just the event.
  BEGIN
    PERFORM fixture_recovery.recover(id2,2,'fixture-2',7,9,'fixture-reject-event',true,reason);
    RAISE EXCEPTION 'Expected event constraint failure';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF NOT EXISTS(SELECT 1 FROM fixture_recovery.sessions WHERE id='fixture-2' AND status='STARTED' AND updated_revision=9)
    OR NOT EXISTS(SELECT 1 FROM fixture_recovery.applications WHERE candidate=2 AND status='ROLEPLAY_IN_PROGRESS' AND version=7)
    OR EXISTS(SELECT 1 FROM fixture_recovery.events)
  THEN RAISE EXCEPTION 'Partial recovery survived event failure'; END IF;
  IF fixture_recovery.recover(id1,1,'fixture-1',7,9,'fixture-admin',true,reason)<>'RECORDED'
    OR fixture_recovery.recover(id1,1,'fixture-1',7,9,'fixture-admin',true,reason)<>'EXISTING'
  THEN RAISE EXCEPTION 'Recovery or repeat guard failed'; END IF;
  IF NOT EXISTS(SELECT 1 FROM fixture_recovery.sessions WHERE id='fixture-1' AND status='CANCELLED' AND updated_revision=10)
    OR NOT EXISTS(SELECT 1 FROM fixture_recovery.applications WHERE candidate=1 AND status='ROLEPLAY_PENDING' AND version=8)
    OR (SELECT count(*) FROM fixture_recovery.events WHERE request_id=id1 AND candidate=1 AND session_id='fixture-1' AND prior_version=7 AND next_version=8 AND validated_ack)<>1
    OR (SELECT count(*) FROM fixture_recovery.events)<>1
    OR (SELECT count(*) FROM fixture_recovery.sessions)<>3
    OR EXISTS(SELECT * FROM fixture_recovery.scenarios EXCEPT ALL SELECT * FROM fixture_recovery.original_scenarios)
    OR EXISTS(SELECT * FROM fixture_recovery.original_scenarios EXCEPT ALL SELECT * FROM fixture_recovery.scenarios)
    OR EXISTS(SELECT * FROM fixture_recovery.access EXCEPT ALL SELECT * FROM fixture_recovery.original_access)
    OR EXISTS(SELECT * FROM fixture_recovery.original_access EXCEPT ALL SELECT * FROM fixture_recovery.access)
  THEN RAISE EXCEPTION 'Recovery history or audit event mismatch'; END IF;
END;
$test$;
-- Commit fixture setup only inside this disposable CI database, so independent
-- sessions can observe real transaction boundaries.
INSERT INTO fixture_recovery.applications SELECT n,'ROLEPLAY_IN_PROGRESS',7 FROM generate_series(4,11) n;
INSERT INTO fixture_recovery.sessions(id,candidate,status,progress,updated_revision)
SELECT 'fixture-'||n,n,'STARTED',0,9 FROM generate_series(4,11) n;
INSERT INTO fixture_recovery.scenarios SELECT 'fixture-'||n,0,'' FROM generate_series(4,11) n;
INSERT INTO fixture_recovery.access SELECT 'fixture-'||n,true,false,false,true FROM generate_series(4,11) n;
-- A cooperating assignment writer must wait for the same recipient lock,
-- then use a fresh application and attempt read. No actual assignment API.
CREATE FUNCTION fixture_recovery.assign(p_candidate integer)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Requires READ COMMITTED';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('roleplay:candidate:'||p_candidate,0));
  IF NOT EXISTS(SELECT 1 FROM fixture_recovery.applications WHERE candidate=p_candidate AND status='ROLEPLAY_PENDING')
    OR EXISTS(SELECT 1 FROM fixture_recovery.sessions WHERE candidate=p_candidate AND status NOT IN ('CANCELLED','EXPIRED'))
  THEN RETURN 'BLOCKED'; END IF;
  INSERT INTO fixture_recovery.sessions(id,candidate,status,progress,updated_revision)
    VALUES('replacement-'||p_candidate,p_candidate,'INVITED',0,1);
  INSERT INTO fixture_recovery.scenarios VALUES('replacement-'||p_candidate,0,'fixture-audio');
  RETURN 'ASSIGNED';
END;
$fn$;
CREATE FUNCTION fixture_recovery.attempt(p_candidate integer,p_request integer)
RETURNS text LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
  SELECT fixture_recovery.recover(
    ('123e4567-e89b-42d3-a456-'||lpad(p_request::text,12,'0'))::uuid,
    p_candidate,'fixture-'||p_candidate,7,9,'fixture-admin',true,'Synthetic reviewed incomplete exercise');
$fn$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA fixture_recovery FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
SQL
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
  local first_sql="$1" first_expected="$2" second_sql="$3" finish="$4" second_expected="$5"
  mkfifo "$tmp/commands"
  exec 3<>"$tmp/commands"
  (db <"$tmp/commands" >"$tmp/first.log" 2>&1) &
  first_pid=$!
  printf '%s\n' "SET application_name='recovery-race-first';" "BEGIN ISOLATION LEVEL READ COMMITTED;" \
    "SET LOCAL statement_timeout='20s';" "SET LOCAL idle_in_transaction_session_timeout='25s';" \
    "$first_sql;" '\echo FIRST_READY' >&3
  local ready=false
  for ((i=0;i<100;i++)); do
    if grep -qx FIRST_READY "$tmp/first.log"; then ready=true; break; fi
    sleep .1
  done
  [[ "$ready" == true ]]
  grep -qx "$first_expected" "$tmp/first.log"
  (db >"$tmp/second.log" 2>&1 <<SQL
SET application_name='recovery-race-second';
SET statement_timeout='20s';
$second_sql;
SQL
  ) &
  second_pid=$!
  local blocked=false
  for ((i=0;i<80;i++)); do
    if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity s JOIN pg_stat_activity f ON f.pid=ANY(pg_blocking_pids(s.pid)) WHERE s.application_name='recovery-race-second' AND f.application_name='recovery-race-first')")" == t ]]; then
      blocked=true; break
    fi
    sleep .1
  done
  [[ "$blocked" == true ]]
  printf '%s\n' "$finish;" '\q' >&3
  wait "$first_pid"; first_pid=''
  exec 3>&-
  wait "$second_pid"; second_pid=''
  [[ "$(cat "$tmp/second.log")" == "$second_expected" ]]
  rm -f "$tmp/commands" "$tmp/first.log" "$tmp/second.log"
}
race "SELECT fixture_recovery.attempt(4,104)" RECORDED "SELECT fixture_recovery.attempt(4,204)" COMMIT STALE
race "SELECT fixture_recovery.attempt(5,105)" RECORDED "SELECT fixture_recovery.attempt(5,205)" ROLLBACK RECORDED
race "SELECT fixture_recovery.attempt(6,106)" RECORDED "SELECT fixture_recovery.assign(6)" COMMIT ASSIGNED
race "SELECT fixture_recovery.attempt(7,107)" RECORDED "SELECT fixture_recovery.assign(7)" ROLLBACK BLOCKED
race "SELECT fixture_recovery.assign(8)" BLOCKED "SELECT fixture_recovery.attempt(8,108)" COMMIT RECORDED
# Same request and exact intent after commit, then after rollback.
race "SELECT fixture_recovery.attempt(9,109)" RECORDED "SELECT fixture_recovery.attempt(9,109)" COMMIT EXISTING
race "SELECT fixture_recovery.attempt(10,110)" RECORDED "SELECT fixture_recovery.attempt(10,110)" ROLLBACK RECORDED
# Globally reused operation identifier cannot mutate another candidate.
race "SELECT fixture_recovery.attempt(7,107)" RECORDED "SELECT fixture_recovery.attempt(11,107)" COMMIT REJECTED
db <<'SQL'
DO $test$
BEGIN
  IF (SELECT count(*) FROM fixture_recovery.events)<>8
    OR (SELECT count(*) FROM fixture_recovery.events WHERE candidate IN (4,5,6,8))<>4
    OR NOT EXISTS(SELECT 1 FROM fixture_recovery.events WHERE candidate=5 AND request_id='123e4567-e89b-42d3-a456-000000000205')
    OR (SELECT count(*) FROM fixture_recovery.events WHERE candidate IN (7,9,10))<>3
    OR EXISTS(SELECT 1 FROM fixture_recovery.events WHERE candidate=11)
    OR (SELECT count(*) FROM fixture_recovery.sessions WHERE id LIKE 'replacement-%')<>1
    OR NOT EXISTS(SELECT 1 FROM fixture_recovery.sessions WHERE id='replacement-6' AND candidate=6 AND status='INVITED')
    OR NOT EXISTS(SELECT 1 FROM fixture_recovery.scenarios WHERE session_id='replacement-6' AND audio='fixture-audio')
    OR (SELECT count(*) FROM fixture_recovery.sessions WHERE candidate IN (4,5,6,8) AND status='CANCELLED' AND updated_revision=10)<>4
    OR (SELECT count(*) FROM fixture_recovery.applications WHERE candidate IN (4,5,6,8) AND status='ROLEPLAY_PENDING' AND version=8)<>4
    OR NOT EXISTS(SELECT 1 FROM fixture_recovery.sessions WHERE id='fixture-11' AND status='STARTED' AND updated_revision=9)
    OR NOT EXISTS(SELECT 1 FROM fixture_recovery.applications WHERE candidate=11 AND status='ROLEPLAY_IN_PROGRESS' AND version=7)
    OR (SELECT count(*) FROM fixture_recovery.scenarios WHERE session_id LIKE 'fixture-%' AND audio='' AND ordinal=0)<>11
    OR (SELECT count(*) FROM fixture_recovery.access WHERE validated AND NOT started AND NOT consumed AND expired)<>11
  THEN RAISE EXCEPTION 'Recovery race or preserved history mismatch'; END IF;
END;
$test$;
-- A later assignment must not invalidate a genuine historical receipt.
-- Verify replay in a new connection, including after application advancement.
DO $test$
DECLARE
  req uuid := '123e4567-e89b-42d3-a456-000000000106';
  reason text := 'Synthetic reviewed incomplete exercise';
  r text;
BEGIN
  UPDATE fixture_recovery.applications SET status='ROLEPLAY_IN_PROGRESS',version=9 WHERE candidate=6;
  IF fixture_recovery.attempt(6,106)<>'EXISTING'
    OR fixture_recovery.recover(req,6,'fixture-6',7,9,'other-admin',true,reason)<>'REJECTED'
    OR fixture_recovery.recover(req,6,'fixture-6',7,8,'fixture-admin',true,reason)<>'REJECTED'
    OR fixture_recovery.recover(req,6,'fixture-6',6,9,'fixture-admin',true,reason)<>'REJECTED'
    OR fixture_recovery.recover(req,6,'replacement-6',7,9,'fixture-admin',true,reason)<>'REJECTED'
    OR fixture_recovery.recover(req,6,'fixture-6',7,9,'fixture-admin',false,reason)<>'REJECTED'
    OR fixture_recovery.recover(req,6,'fixture-6',7,9,'fixture-admin',true,reason||' changed')<>'REJECTED'
    OR fixture_recovery.attempt(11,106)<>'REJECTED'
    OR fixture_recovery.attempt(6,306)<>'STALE'
  THEN RAISE EXCEPTION 'Receipt replay identity guard failed'; END IF;
  IF NOT EXISTS(SELECT 1 FROM fixture_recovery.applications WHERE candidate=6 AND status='ROLEPLAY_IN_PROGRESS' AND version=9)
    OR NOT EXISTS(SELECT 1 FROM fixture_recovery.sessions WHERE id='replacement-6' AND status='INVITED')
    OR NOT EXISTS(SELECT 1 FROM fixture_recovery.events WHERE request_id=req AND prior_session_revision=9 AND next_session_revision=10)
    OR (SELECT count(*) FROM fixture_recovery.events)<>8
    OR (SELECT count(*) FROM fixture_recovery.sessions)<>12
  THEN RAISE EXCEPTION 'Receipt replay changed later state'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_schema_privilege(r,'fixture_recovery','USAGE')
      OR has_table_privilege(r,'fixture_recovery.events','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_function_privilege(r,'fixture_recovery.recover(uuid,integer,text,integer,integer,text,boolean,text)','EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected receipt access'; END IF;
  END LOOP;
  BEGIN UPDATE fixture_recovery.events SET reason='changed'; RAISE EXCEPTION 'Update allowed';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  BEGIN DELETE FROM fixture_recovery.events; RAISE EXCEPTION 'Delete allowed';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  BEGIN TRUNCATE fixture_recovery.events; RAISE EXCEPTION 'Truncate allowed';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END;
$test$;
DROP SCHEMA fixture_recovery CASCADE;
SQL
[[ "$(db -c "SELECT to_regnamespace('fixture_recovery') IS NULL")" == t ]]
echo 'Synthetic candidate recovery: eight blocking commit/rollback races and historical receipts verified'
echo 'Synthetic incomplete roleplay recovery: guarded state changes, event rollback and preserved history verified'
