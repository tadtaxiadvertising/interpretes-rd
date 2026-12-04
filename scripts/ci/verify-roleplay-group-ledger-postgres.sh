#!/usr/bin/env bash
# Dedicated CI container only. Never use DATABASE_URL or application secrets.
set -euo pipefail
: "${POSTGRES_CONTAINER:?Dedicated PostgreSQL service container required}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
db() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d roleplay_group_ledger_test "$@"
}
[[ "$(db -c 'SELECT current_database()')" == roleplay_group_ledger_test ]]
[[ "$(db -c "SELECT to_regclass('public.roleplay_group_creation_requests') IS NULL AND to_regclass('public.roleplay_sessions') IS NULL")" == t ]]
workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
schema="$root/docs/operations/staged-sql/roleplay-group-creation-requests.sql"
db <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
ALTER DEFAULT PRIVILEGES GRANT SELECT,INSERT,UPDATE,DELETE,TRUNCATE ON TABLES TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;
CREATE TABLE public.roleplay_sessions(id text PRIMARY KEY, recruitment_candidate_id integer NOT NULL);
SQL
db < "$schema"
[[ "$(db -c "SELECT to_regclass('public.roleplay_group_creation_requests') IS NULL")" == t ]]
python3 - "$schema" <<'PY' | db
import pathlib,re,sys
source=pathlib.Path(sys.argv[1]).read_text().rstrip()
assert len(re.findall(r'^BEGIN;$',source,re.M))==1
assert len(re.findall(r'^ROLLBACK;$',source,re.M))==1 and source.endswith('ROLLBACK;')
print(source[:-len('ROLLBACK;')]+'COMMIT;')
PY
# Exercise the actual tagged SQL templates from the adapter, not independently
# rewritten equivalents. Substitute only allowlisted parameters with psql
# quoted variables. Any unexpected template modification fails the test.
python3 - "$root/src/lib/roleplay/group-creation-ledger.ts" "$workdir" <<'PY'
import pathlib,re,sys
source=pathlib.Path(sys.argv[1]).read_text()
out=pathlib.Path(sys.argv[2])
mapping={
 'actor': 'actor', 'key':'key',
 'identity.actorUserId':'actor','identity.requestKey':'key',
 'identity.payloadHash':'hash','JSON.stringify(identity)':'identity',
 'token':'token','claimToken':'token',
 'receipt.status':'status','JSON.stringify(receipt)':'receipt',
}
templates=re.findall(r'\x60([^\x60]*?(?:FROM|INTO|UPDATE) public\.roleplay_group_creation_requests[^\x60]*)\x60',source,re.S)
assert len(templates)==3, f'Expected three ledger SQL templates, got {len(templates)}'
for name,anchor in [('read','SELECT actor_user_id'),('claim','INSERT INTO'),('complete','UPDATE public')]:
    matches=[s for s in templates if anchor in s]
    assert len(matches)==1, name
    sql=re.sub(r'\$\{([^}]+)\}',lambda m: ":'"+mapping[m.group(1)]+"'",matches[0].strip())
    assert '${' not in sql
    (out/(name+'.sql')).write_text(sql+';\n')
PY
db <<'SQL'
DO $test$
DECLARE r text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.roleplay_group_creation_requests'::regclass) THEN RAISE EXCEPTION 'Missing RLS'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(r,'public.roleplay_group_creation_requests','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_function_privilege(r,'public.guard_roleplay_group_creation_request()','EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected grants for %',r; END IF;
  END LOOP;
END
$test$;
SQL
key='123e4567-e89b-42d3-a456-426614174000'
token1='123e4567-e89b-42d3-a456-426614174001'
token2='123e4567-e89b-42d3-a456-426614174002'
hash="$(printf '%064d' 0)"
identity() {
  printf '{"actorUserId":"%s","requestKey":"%s","payloadHash":"%s","recipientType":"selected-candidates","recipientIds":[1,2],"projectPart":null,"scenarioCount":1}' "$1" "$key" "$hash"
}
claim() {
  db -v actor="$1" -v key="$key" -v hash="$hash" -v identity="$(identity "$1")" -v token="$2"
}
receipt='{"status":"COMPLETED","requestedCount":2,"createdCount":1,"skippedCount":1,"unavailableCount":0,"scenarioCount":1,"recipients":[{"recipientId":1,"status":"created","sessionId":"s1"},{"recipientId":2,"status":"blocked"}]}'
complete() {
  db -v actor=admin-1 -v key="$key" -v hash="$hash" -v identity="$(identity admin-1)" -v token="$1" -v status=COMPLETED -v receipt="$receipt"
}
# Two independent clients compete for one actor/key. Hold the first transaction
# open so the other client must wait on the unique constraint.
{ printf "BEGIN; SET LOCAL application_name='group-claim-first'; SET LOCAL lock_timeout='10s';\n"; cat "$workdir/claim.sql"; printf 'SELECT pg_sleep(3); COMMIT;\n'; } | claim admin-1 "$token1" > "$workdir/first" &
first=$!
ready=false
for _ in $(seq 1 100); do
  if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='group-claim-first' AND wait_event='PgSleep')")" == t ]]; then ready=true; break; fi
  sleep .05
done
[[ "$ready" == true ]]
claim admin-1 "$token2" < "$workdir/claim.sql" > "$workdir/second"
wait "$first"
[[ "$(grep -c "^$token1$" "$workdir/first")" == 1 ]]
[[ ! -s "$workdir/second" ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_group_creation_requests WHERE actor_user_id='admin-1'")" == 1 ]]
# Same UUID belongs to a distinct actor; never use another actor's row.
[[ "$(claim admin-2 "$token2" < "$workdir/claim.sql")" == "$token2" ]]
# Wrong token -> zero affected rows. The fixture follows the adapter's
# required contract: an unsuccessful CAS aborts the enclosing transaction.
{ printf "BEGIN; INSERT INTO public.roleplay_sessions VALUES ('s1',1);\n"; cat "$workdir/complete.sql"; printf '\\echo :ROW_COUNT\nROLLBACK;\n'; } | complete "$token2" > "$workdir/wrong"
[[ "$(cat "$workdir/wrong")" == 0 ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions")" == 0 ]]
[[ "$(db -c "SELECT status FROM public.roleplay_group_creation_requests WHERE actor_user_id='admin-1'")" == IN_PROGRESS ]]
# A successful CAS followed by an actual SQL failure must roll back on
# disconnect (ON_ERROR_STOP). Do not swallow the failing transaction.
if { printf "BEGIN; INSERT INTO public.roleplay_sessions VALUES ('s1',1);\n"; cat "$workdir/complete.sql"; printf '\\echo :ROW_COUNT\nSELECT 1/0; COMMIT;\n'; } | complete "$token1" > "$workdir/rollback" 2> "$workdir/rollback-error"; then
  echo 'Unexpected commit after simulated failure' >&2; exit 1
fi
[[ "$(cat "$workdir/rollback")" == 1 ]]
grep -q 'division by zero' "$workdir/rollback-error"
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions")" == 0 ]]
[[ "$(db -c "SELECT status FROM public.roleplay_group_creation_requests WHERE actor_user_id='admin-1'")" == IN_PROGRESS ]]
# Successful publication and receipt share one commit.
{ printf "BEGIN; INSERT INTO public.roleplay_sessions VALUES ('s1',1);\n"; cat "$workdir/complete.sql"; printf '\\echo :ROW_COUNT\nCOMMIT;\n'; } | complete "$token1" > "$workdir/commit"
[[ "$(cat "$workdir/commit")" == 1 ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions")" == 1 ]]
[[ "$(db -c "SELECT status FROM public.roleplay_group_creation_requests WHERE actor_user_id='admin-1'")" == COMPLETED ]]
# Simulate a lost HTTP response: lookup is actor-scoped, read-only, excludes
# private claim token and returns the original committed receipt.
db -v actor=admin-1 -v key="$key" < "$workdir/read.sql" > "$workdir/receipt"
grep -q '"sessionId": "s1"' "$workdir/receipt"
if grep -q "$token1" "$workdir/receipt"; then echo "Private token leaked" >&2; exit 1; fi
db -v actor=admin-2 -v key="$key" < "$workdir/read.sql" > "$workdir/other"
grep -q IN_PROGRESS "$workdir/other"
if grep -q '"sessionId": "s1"' "$workdir/other"; then echo "Foreign receipt leaked" >&2; exit 1; fi
[[ -z "$(db -v actor=admin-3 -v key="$key" < "$workdir/read.sql")" ]]
# Replayed completion cannot publish another session; CAS affects zero rows.
{ printf "BEGIN; INSERT INTO public.roleplay_sessions VALUES ('duplicate',1);\n"; cat "$workdir/complete.sql"; printf '\\echo :ROW_COUNT\nROLLBACK;\n'; } | complete "$token1" > "$workdir/replay"
[[ "$(cat "$workdir/replay")" == 0 ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions")" == 1 ]]
db <<'SQL'
DO $test$
BEGIN
  BEGIN
    UPDATE public.roleplay_group_creation_requests SET receipt='{}' WHERE actor_user_id='admin-1';
    RAISE EXCEPTION 'Final receipt mutated';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.roleplay_group_creation_requests WHERE actor_user_id='admin-1';
    RAISE EXCEPTION 'Final claim deleted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_group_creation_requests SET status='NO_CREATIONS',receipt=NULL,completed_at=now() WHERE actor_user_id='admin-2';
    RAISE EXCEPTION 'Null final receipt accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END
$test$;
SQL
# Explicit no-creations terminal result must be different from success,
# and must not modify any session.
none='{"status":"NO_CREATIONS","requestedCount":2,"createdCount":0,"skippedCount":1,"unavailableCount":1,"scenarioCount":1,"recipients":[{"recipientId":1,"status":"blocked"},{"recipientId":2,"status":"unavailable"}]}'
{ cat "$workdir/complete.sql"; printf '\\echo :ROW_COUNT\n'; } | db -v actor=admin-2 -v key="$key" -v hash="$hash" -v identity="$(identity admin-2)" -v token="$token2" -v status=NO_CREATIONS -v receipt="$none" > "$workdir/none"
[[ "$(cat "$workdir/none")" == 1 ]]
[[ "$(db -c "SELECT status FROM public.roleplay_group_creation_requests WHERE actor_user_id='admin-2'")" == NO_CREATIONS ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions")" == 1 ]]
# The provenance schema refuses historical claims. Use a SECOND disposable
# database so the earlier legacy ledger checks stay intact.
docker exec -i "$POSTGRES_CONTAINER" createdb -U postgres roleplay_group_evidence_test
db() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d roleplay_group_evidence_test "$@"
}
[[ "$(db -c 'SELECT current_database()')" == roleplay_group_evidence_test ]]
db <<'SQL'
CREATE TABLE public.recruitment_candidates(id integer PRIMARY KEY);
CREATE TABLE public.interpreters(id integer PRIMARY KEY);
INSERT INTO public.recruitment_candidates VALUES (1),(2);
INSERT INTO public.interpreters VALUES (9);
CREATE TABLE public.roleplay_sessions(id text PRIMARY KEY,recruitment_candidate_id integer,interpreter_id integer);
CREATE TABLE public.roleplay_scenarios(id text PRIMARY KEY,session_id text NOT NULL REFERENCES public.roleplay_sessions(id),"order" integer NOT NULL);
INSERT INTO public.roleplay_sessions VALUES ('legacy',1,9);
SQL
for schema in roleplay-sequential-registry.sql roleplay-group-creation-requests.sql roleplay-group-session-provenance.sql; do
  python3 - "$root/docs/operations/staged-sql/$schema" <<'PY' | db
import pathlib,sys
s=pathlib.Path(sys.argv[1]).read_text().rstrip()
assert s.splitlines().count('BEGIN;')==1
assert s.splitlines().count('ROLLBACK;')==1 and s.endswith('ROLLBACK;')
print(s[:-len('ROLLBACK;')]+'COMMIT;')
PY
done
claim admin-1 "$token1" < "$workdir/claim.sql" >/dev/null
claim admin-2 "$token2" < "$workdir/claim.sql" >/dev/null
db <<'SQL'
BEGIN;
INSERT INTO public.roleplay_sessions(id,recruitment_candidate_id,interpreter_id,group_actor_user_id,group_request_key)
VALUES ('s1',1,9,'admin-1','123e4567-e89b-42d3-a456-426614174000'),
       ('foreign',1,9,'admin-2','123e4567-e89b-42d3-a456-426614174000');
INSERT INTO public.roleplay_scenarios VALUES ('turn1','s1',0),('foreign-turn','foreign',0);
UPDATE public.roleplay_group_creation_requests SET status='COMPLETED',completed_at=now(),
 receipt='{"status":"COMPLETED","recipients":[{"recipientId":1,"status":"created","sessionId":"s1"},{"recipientId":2,"status":"blocked"}]}' WHERE actor_user_id='admin-1';
UPDATE public.roleplay_group_creation_requests SET status='COMPLETED',completed_at=now(),
 receipt='{"status":"COMPLETED","recipients":[{"recipientId":1,"status":"created","sessionId":"foreign"},{"recipientId":2,"status":"blocked"}]}' WHERE actor_user_id='admin-2';
COMMIT;
SQL
python3 - "$root/src/lib/roleplay/group-creation-evidence.ts" "$workdir" <<'PY'
import pathlib,re,sys
source=pathlib.Path(sys.argv[1]).read_text()
matches=re.findall(r'\x60([^\x60]*?FROM public\.roleplay_sessions s[^\x60]*)\x60',source,re.S)
assert len(matches)==1
sql=matches[0].strip()
mapping={'actor':":'actor'",'key':":'key'",'MAX_CUSTOM_ROLEPLAY_RECIPIENTS+1':'51'}
sql=re.sub(r'\$\{([^}]+)\}',lambda m:mapping[m.group(1)],sql)
(pathlib.Path(sys.argv[2])/'evidence.sql').write_text('SELECT row_to_json(evidence) FROM ('+sql+') evidence;\n')
PY
read_evidence() {
  { printf 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n'; cat "$workdir/evidence.sql"; printf 'COMMIT;\n'; } | db -v actor="$1" -v key="$key"
}
read_evidence admin-1 > "$workdir/unbound"
read_evidence admin-2 > "$workdir/foreign"
[[ -z "$(read_evidence admin-3)" ]]
python3 - "$workdir/unbound" "$workdir/foreign" <<'PY'
import json,pathlib,sys
r=json.loads(pathlib.Path(sys.argv[1]).read_text())
f=json.loads(pathlib.Path(sys.argv[2]).read_text())
assert r['sessionId']=='s1' and r['candidateId']==1 and r['interpreterId']==9
assert r['originActor']=='admin-1' and r['originKey']=='123e4567-e89b-42d3-a456-426614174000'
assert r['bindingSessionId'] is None and r['sealed'] is None
assert r['scenarioCount']==1 and r['distinctOrders']==1 and r['firstOrder']==r['lastOrder']==0
assert f['sessionId']=='foreign' and f['originActor']=='admin-2'
PY
db <<'SQL'
INSERT INTO public.roleplay_projects(id,created_by) VALUES ('00000000-0000-0000-0000-000000000001','fixture');
INSERT INTO public.roleplay_project_versions(id,project_id,version_number,part_count,manifest_digest)
VALUES ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001',1,1,repeat('b',64));
INSERT INTO public.roleplay_project_parts VALUES ('00000000-0000-0000-0000-000000000011',1,repeat('a',64));
UPDATE public.roleplay_project_versions SET sealed=true WHERE version_number=1;
INSERT INTO public.roleplay_project_assignments(session_id,version_id,part_number,part_digest,candidate_id)
VALUES ('s1','00000000-0000-0000-0000-000000000011',1,repeat('a',64),1);
INSERT INTO public.roleplay_scenarios VALUES ('turn2','s1',0);
SQL
read_evidence admin-1 > "$workdir/bound"
python3 - "$workdir/bound" <<'PY'
import json,pathlib,sys
r=json.loads(pathlib.Path(sys.argv[1]).read_text())
assert r['bindingSessionId']=='s1' and r['bindingCandidateId']==1 and r['bindingInterpreterId'] is None
assert r['sealed'] is True and r['versionId']=='00000000-0000-0000-0000-000000000011'
assert r['partNumber']==1 and r['partDigest']==r['verifiedPartDigest']=='a'*64
assert r['scenarioCount']==2 and r['distinctOrders']==1
PY
echo 'Isolated group ledger PostgreSQL checks passed.'
