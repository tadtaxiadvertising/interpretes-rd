#!/usr/bin/env bash
# Dedicated disposable CI database only.
set -euo pipefail
: "${POSTGRES_CONTAINER:?Dedicated PostgreSQL service container required}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
db() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d roleplay_group_origin_test "$@"
}
[[ "$(db -c 'SELECT current_database()')" == roleplay_group_origin_test ]]
[[ "$(db -c "SELECT to_regclass('public.roleplay_sessions') IS NULL AND to_regclass('public.roleplay_group_creation_requests') IS NULL")" == t ]]
workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
apply_fixture() {
  python3 - "$root/docs/operations/staged-sql/$1" <<'PY' | db
import pathlib,sys
s=pathlib.Path(sys.argv[1]).read_text().rstrip()
assert s.splitlines().count('BEGIN;')==1
assert s.splitlines().count('ROLLBACK;')==1 and s.endswith('ROLLBACK;')
print(s[:-len('ROLLBACK;')]+'COMMIT;')
PY
}
db <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;
CREATE TABLE public.recruitment_candidates(id integer PRIMARY KEY);
CREATE TABLE public.interpreters(id integer PRIMARY KEY);
CREATE TABLE public.roleplay_sessions (
  id text PRIMARY KEY,
  recruitment_candidate_id integer REFERENCES public.recruitment_candidates(id) ON DELETE SET NULL,
  interpreter_id integer REFERENCES public.interpreters(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'DRAFT'
);
INSERT INTO public.recruitment_candidates VALUES (1),(2),(3);
INSERT INTO public.interpreters VALUES (1),(2);
INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,interpreter_id) VALUES ('legacy',1,1);
SQL
apply_fixture roleplay-sequential-registry.sql
apply_fixture roleplay-group-creation-requests.sql
db < "$root/docs/operations/staged-sql/roleplay-group-session-provenance.sql"
[[ "$(db -c "SELECT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='roleplay_sessions' AND column_name='group_request_key')")" == t ]]
apply_fixture roleplay-group-session-provenance.sql
db <<'SQL'
CREATE FUNCTION pg_temp.fixture_claim(actor text,k uuid,t uuid,kind text,ids jsonb) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.roleplay_group_creation_requests(actor_user_id,request_key,payload_hash,identity,claim_token)
  VALUES(actor,k,repeat('a',64),jsonb_build_object('actorUserId',actor,'requestKey',k::text,
    'payloadHash',repeat('a',64),'recipientType',kind,'recipientIds',ids,'projectPart',NULL,'scenarioCount',1),t)
$f$;
SELECT pg_temp.fixture_claim('admin-a','123e4567-e89b-42d3-a456-426614174000','123e4567-e89b-42d3-a456-426614174001','selected-candidates','[1,2]');
SELECT pg_temp.fixture_claim('admin-b','123e4567-e89b-42d3-a456-426614174000','123e4567-e89b-42d3-a456-426614174002','selected-candidates','[1]');
SELECT pg_temp.fixture_claim('admin-i','123e4567-e89b-42d3-a456-426614174000','123e4567-e89b-42d3-a456-426614174003','selected-interpreters','[1]');
DO $test$
DECLARE r text; f text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    FOREACH f IN ARRAY ARRAY['guard_roleplay_group_session_origin','guard_roleplay_group_receipt_origin','check_roleplay_group_origin_finalized'] LOOP
      IF has_function_privilege(r,'public.'||f||'()','EXECUTE') THEN RAISE EXCEPTION 'Unexpected trigger grant'; END IF;
    END LOOP;
  END LOOP;
  BEGIN
    UPDATE public.roleplay_sessions SET group_actor_user_id='admin-a',group_request_key='123e4567-e89b-42d3-a456-426614174000' WHERE id='legacy';
    RAISE EXCEPTION 'Retroactive attribution accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,group_actor_user_id,group_request_key) VALUES ('foreign',3,'admin-a','123e4567-e89b-42d3-a456-426614174000');
    RAISE EXCEPTION 'Foreign candidate accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,interpreter_id,group_actor_user_id,group_request_key) VALUES ('wrong-kind',1,1,'admin-i','123e4567-e89b-42d3-a456-426614174000');
    RAISE EXCEPTION 'Candidate precedence bypassed';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,group_actor_user_id,group_request_key) VALUES ('missing-claim',1,'unknown','123e4567-e89b-42d3-a456-426614174000');
    RAISE EXCEPTION 'Missing claim accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,group_actor_user_id) VALUES ('half-origin',1,'admin-a');
    RAISE EXCEPTION 'Partial origin accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_group_creation_requests SET status='COMPLETED', completed_at=now(),
      receipt='{"status":"COMPLETED","recipients":[{"status":"created","recipientId":1,"sessionId":"legacy"}]}'
      WHERE actor_user_id='admin-a';
    RAISE EXCEPTION 'Legacy session claimed';
  EXCEPTION WHEN check_violation THEN NULL; END;
END
$test$;
SQL
# The deferred trigger must reject an actual COMMIT without a receipt.
if db > "$workdir/pending" 2>&1 <<'SQL'
BEGIN;
INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,group_actor_user_id,group_request_key)
VALUES ('pending',1,'admin-a','123e4567-e89b-42d3-a456-426614174000');
COMMIT;
SQL
then
  echo 'Unconfirmed group session committed' >&2; exit 1
fi
grep -q 'Group session and completed receipt must commit together' "$workdir/pending"
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions WHERE id='pending'")" == 0 ]]
db <<'SQL'
BEGIN;
INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,interpreter_id,group_actor_user_id,group_request_key)
VALUES ('s1',1,1,'admin-a','123e4567-e89b-42d3-a456-426614174000'),
       ('s2',2,NULL,'admin-a','123e4567-e89b-42d3-a456-426614174000');
DO $test$
BEGIN
  BEGIN
    INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,group_actor_user_id,group_request_key) VALUES ('dup',1,'admin-a','123e4567-e89b-42d3-a456-426614174000');
    RAISE EXCEPTION 'Duplicate recipient accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_group_creation_requests SET status='COMPLETED',completed_at=now(),
      receipt='{"status":"COMPLETED","recipients":[{"status":"created","recipientId":1,"sessionId":"s1"}]}'
      WHERE actor_user_id='admin-a';
    RAISE EXCEPTION 'Partial receipt accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_group_creation_requests SET status='COMPLETED',completed_at=now(),
      receipt='{"status":"COMPLETED","recipients":[{"status":"created","recipientId":1,"sessionId":"s1"},{"status":"created","recipientId":1,"sessionId":"s1"}]}'
      WHERE actor_user_id='admin-a';
    RAISE EXCEPTION 'Duplicate receipt accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_group_creation_requests SET status='NO_CREATIONS',completed_at=now(),
      receipt='{"status":"NO_CREATIONS","recipients":[]}' WHERE actor_user_id='admin-a';
    RAISE EXCEPTION 'Zero result accepted with sessions';
  EXCEPTION WHEN check_violation THEN NULL; END;
END
$test$;
UPDATE public.roleplay_group_creation_requests SET status='COMPLETED',completed_at=now(),
  receipt='{"status":"COMPLETED","recipients":[{"status":"created","recipientId":1,"sessionId":"s1"},{"status":"created","recipientId":2,"sessionId":"s2"}]}'
  WHERE actor_user_id='admin-a';
COMMIT;
DO $test$
BEGIN
  BEGIN
    UPDATE public.roleplay_group_creation_requests SET status='COMPLETED',completed_at=now(),
      receipt='{"status":"COMPLETED","recipients":[{"status":"created","recipientId":1,"sessionId":"s1"}]}' WHERE actor_user_id='admin-b';
    RAISE EXCEPTION 'Other actor session accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,group_actor_user_id,group_request_key) VALUES ('late',1,'admin-a','123e4567-e89b-42d3-a456-426614174000');
    RAISE EXCEPTION 'Completed claim accepted new session';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_sessions SET recruitment_candidate_id=3 WHERE id='s1';
    RAISE EXCEPTION 'Owner changed';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.roleplay_sessions WHERE id='s1';
    RAISE EXCEPTION 'Evidence deleted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.recruitment_candidates WHERE id=1;
    RAISE EXCEPTION 'Candidate deletion detached evidence';
  EXCEPTION WHEN check_violation THEN NULL; END;
END
$test$;
UPDATE public.roleplay_sessions SET interpreter_id=2,status='EVALUATED' WHERE id='s1';
UPDATE public.roleplay_sessions SET status='STARTED' WHERE id='legacy';
UPDATE public.roleplay_group_creation_requests SET status='NO_CREATIONS',completed_at=now(),
 receipt='{"status":"NO_CREATIONS","recipients":[{"status":"blocked","recipientId":1}]}' WHERE actor_user_id='admin-b';
BEGIN;
INSERT INTO public.roleplay_sessions(id,interpreter_id,group_actor_user_id,group_request_key)
VALUES ('i1',1,'admin-i','123e4567-e89b-42d3-a456-426614174000');
UPDATE public.roleplay_group_creation_requests SET status='COMPLETED',completed_at=now(),
 receipt='{"status":"COMPLETED","recipients":[{"status":"created","recipientId":1,"sessionId":"i1"}]}' WHERE actor_user_id='admin-i';
COMMIT;
SQL
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions WHERE group_request_key IS NOT NULL")" == 3 ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions WHERE group_request_key IS NULL AND id='legacy'")" == 1 ]]
# Race two writers for one pending claim. The first holds the claim row lock,
# then commits the matching receipt. The second must see the terminal state.
db <<'SQL'
INSERT INTO public.roleplay_group_creation_requests(actor_user_id,request_key,payload_hash,identity,claim_token)
VALUES ('admin-race','123e4567-e89b-42d3-a456-426614174010',repeat('a',64),
 '{"actorUserId":"admin-race","requestKey":"123e4567-e89b-42d3-a456-426614174010","payloadHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","recipientType":"selected-candidates","recipientIds":[1,2],"projectPart":null,"scenarioCount":1}',
 '123e4567-e89b-42d3-a456-426614174011');
SQL
db > "$workdir/race-first" 2>&1 <<'SQL' &
BEGIN;
SET LOCAL application_name='origin-first';
SET LOCAL lock_timeout='10s';
INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,group_actor_user_id,group_request_key)
VALUES ('race-winner',1,'admin-race','123e4567-e89b-42d3-a456-426614174010');
SELECT pg_sleep(3);
UPDATE public.roleplay_group_creation_requests SET status='COMPLETED',completed_at=now(),
 receipt='{"status":"COMPLETED","recipients":[{"status":"created","recipientId":1,"sessionId":"race-winner"},{"status":"blocked","recipientId":2}]}'
 WHERE actor_user_id='admin-race';
COMMIT;
SQL
first=$!
ready=false
for _ in $(seq 1 100); do
  if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='origin-first' AND wait_event='PgSleep')")" == t ]]; then ready=true; break; fi
  sleep .05
done
[[ "$ready" == true ]]
if db > "$workdir/race-second" 2>&1 <<'SQL'
BEGIN;
SET LOCAL lock_timeout='10s';
INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,group_actor_user_id,group_request_key)
VALUES ('race-loser',2,'admin-race','123e4567-e89b-42d3-a456-426614174010');
COMMIT;
SQL
then
  echo 'Concurrent publisher bypassed final receipt' >&2; exit 1
fi
grep -q 'Group session requires pending origin' "$workdir/race-second"
wait "$first"
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions WHERE group_actor_user_id='admin-race'")" == 1 ]]
[[ "$(db -c "SELECT status FROM public.roleplay_group_creation_requests WHERE actor_user_id='admin-race'")" == COMPLETED ]]
echo 'Isolated group session provenance checks passed.'
