#!/usr/bin/env bash
# Dedicated disposable CI service only; no external DB connection strings.
set -euo pipefail
: "${POSTGRES_CONTAINER:?Dedicated PostgreSQL container required}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
db() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d roleplay_qa_revision_test "$@"
}
[[ "$(db -c 'SELECT current_database()')" == roleplay_qa_revision_test ]]
[[ "$(db -c "SELECT to_regclass('public.qa_scores') IS NULL AND to_regclass('public.roleplay_sessions') IS NULL")" == t ]]
db <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
ALTER DEFAULT PRIVILEGES GRANT SELECT,INSERT,UPDATE,DELETE,TRUNCATE ON TABLES TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;
CREATE TABLE public.qa_scores (
  id integer PRIMARY KEY, production_log_id integer, critical_error boolean,
  protocol_score numeric(5,2),interpretation_score numeric(5,2),language_score numeric(5,2),
  service_score numeric(5,2),technical_score numeric(5,2),total_score numeric(5,2)
);
CREATE TABLE public.roleplay_sessions (
  id text PRIMARY KEY, status text NOT NULL, qa_score_id integer UNIQUE REFERENCES public.qa_scores(id) ON DELETE SET NULL
);
INSERT INTO public.qa_scores VALUES (1,NULL,false,8,8,8,8,8,80),(2,42,false,8,8,8,8,8,80),(3,NULL,false,8,8,8,8,8,81);
INSERT INTO public.roleplay_sessions VALUES ('session-a','EVALUATED',1),('session-b','EVALUATED',2),('session-c','EVALUATED',3);
SQL
schema="$root/docs/operations/staged-sql/roleplay-qa-revisions.sql"
db < "$schema"
[[ "$(db -c "SELECT to_regclass('public.roleplay_qa_revisions') IS NULL")" == t ]]
python3 - "$schema" <<'PY' | db
import pathlib,sys
s=pathlib.Path(sys.argv[1]).read_text().rstrip()
assert s.splitlines().count('BEGIN;') == 1
assert s.splitlines().count('ROLLBACK;') == 1 and s.endswith('ROLLBACK;')
print(s[:-len('ROLLBACK;')]+'COMMIT;')
PY
db <<'SQL'
CREATE FUNCTION pg_temp.add_revision(s text,q integer,n integer,k uuid,b integer,a integer,approver text DEFAULT 'approver')
RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.roleplay_qa_revisions(session_id,original_qa_id,revision,request_id,requested_by,approved_by,reason,formula_version,
    before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total)
  VALUES(s,q,n,k,'requester',approver,'Synthetic correction reason','roleplay-decimal-v2',
    array_fill(b,ARRAY[5]),false,b*10,array_fill(a,ARRAY[5]),false,a*10)
$f$;
DO $test$
DECLARE r text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.roleplay_qa_revisions'::regclass) THEN RAISE EXCEPTION 'RLS missing'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(r,'public.roleplay_qa_revisions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
       OR has_function_privilege(r,'public.roleplay_revision_total(integer[],boolean)','EXECUTE')
       OR has_function_privilege(r,'public.guard_roleplay_revision_original()','EXECUTE')
       OR has_function_privilege(r,'public.guard_roleplay_qa_revision()','EXECUTE') THEN RAISE EXCEPTION 'Unexpected ACL'; END IF;
  END LOOP;
  IF public.roleplay_revision_total(ARRAY[1,0,0,0,0],false)<>4
     OR public.roleplay_revision_total(ARRAY[1000,1000,1000,1000,1000],true)<>0
     OR public.roleplay_revision_total(ARRAY[1,2,3,4,NULL]::integer[],false) IS NOT NULL
     OR public.roleplay_revision_total(ARRAY[1001,0,0,0,0],false) IS NOT NULL THEN RAISE EXCEPTION 'Score contract mismatch'; END IF;
  IF public.roleplay_revision_total(ARRAY[357,1000,700,700,700],false)<>7000
     OR public.roleplay_revision_total(ARRAY[101,116,700,700,700],false)<>2568
     OR public.roleplay_revision_total(ARRAY[101,124,700,700,700],false)<>2600
     OR public.roleplay_revision_total(ARRAY[101,275,700,700,700],false)<>3204 THEN
    RAISE EXCEPTION 'Decimal rounding regression';
  END IF;
  BEGIN
    PERFORM pg_temp.add_revision('session-a',1,2,'00000000-0000-0000-0000-000000000002',800,900);
    RAISE EXCEPTION 'Revision gap accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.add_revision('session-a',2,1,'00000000-0000-0000-0000-000000000002',800,900);
    RAISE EXCEPTION 'Foreign QA accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.add_revision('session-b',2,1,'00000000-0000-0000-0000-000000000002',800,900);
    RAISE EXCEPTION 'Production QA accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.add_revision('session-c',3,1,'00000000-0000-0000-0000-000000000002',800,900);
    RAISE EXCEPTION 'Inconsistent original accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.add_revision('session-a',1,1,'00000000-0000-0000-0000-000000000002',800,600);
    RAISE EXCEPTION 'Verdict change accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.add_revision('session-a',1,1,'00000000-0000-0000-0000-000000000002',800,900,'requester');
    RAISE EXCEPTION 'Self approval accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END
$test$;
-- Failed first revisions must not leave a persistent freeze.
DO $test$
BEGIN
  IF EXISTS(SELECT 1 FROM public.qa_scores WHERE roleplay_revision_frozen) THEN
    RAISE EXCEPTION 'Rejected revision froze original';
  END IF;
END
$test$;
SELECT pg_temp.add_revision('session-a',1,1,'00000000-0000-0000-0000-000000000001',800,900);
DO $test$
BEGIN
  BEGIN
    PERFORM pg_temp.add_revision('session-a',1,2,'00000000-0000-0000-0000-000000000002',800,950);
    RAISE EXCEPTION 'Stale snapshot accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.add_revision('session-a',1,2,'00000000-0000-0000-0000-000000000001',900,950);
    RAISE EXCEPTION 'Duplicate request accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF NOT (SELECT roleplay_revision_frozen FROM public.qa_scores WHERE id=1) THEN RAISE EXCEPTION 'Original not frozen'; END IF;
  BEGIN
    UPDATE public.qa_scores SET protocol_score=9,total_score=83.50 WHERE id=1;
    RAISE EXCEPTION 'Original score rewritten';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.qa_scores SET roleplay_revision_frozen=false WHERE id=1;
    RAISE EXCEPTION 'Original unfrozen';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.qa_scores SET critical_error=true,total_score=0 WHERE id=1;
    RAISE EXCEPTION 'Original verdict rewritten';
  EXCEPTION WHEN check_violation THEN NULL; END;
  UPDATE public.qa_scores SET total_score=82 WHERE id=2;
  BEGIN
    UPDATE public.roleplay_qa_revisions SET reason='Rewritten reason';
    RAISE EXCEPTION 'History update accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.roleplay_qa_revisions;
    RAISE EXCEPTION 'History deletion accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_sessions SET qa_score_id=NULL WHERE id='session-a';
    RAISE EXCEPTION 'Original link detached';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.qa_scores WHERE id=1;
    RAISE EXCEPTION 'Original QA deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END
$test$;
SELECT pg_temp.add_revision('session-a',1,2,'00000000-0000-0000-0000-000000000002',900,950);
SQL
[[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_revisions WHERE session_id='session-a'")" == 2 ]]
[[ "$(db -c "SELECT total_score FROM public.qa_scores WHERE id=1")" == 80.00 ]]
# Competing administrators submit different revisions with the same number
# and before snapshot. Wait until the first writer holds the row locks.
workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
db > "$workdir/winner" 2>&1 <<'SQL' &
BEGIN;
SET LOCAL application_name='qa-revision-first';
SET LOCAL statement_timeout='15s';
INSERT INTO public.roleplay_qa_revisions(session_id,original_qa_id,revision,request_id,requested_by,approved_by,reason,formula_version,
 before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total)
VALUES('session-a',1,3,'00000000-0000-0000-0000-000000000003','requester','approver','Synthetic concurrent correction','roleplay-decimal-v2',
 array_fill(950,ARRAY[5]),false,9500,array_fill(960,ARRAY[5]),false,9600);
SELECT pg_sleep(4);
COMMIT;
SQL
first=$!
ready=false
for _ in $(seq 1 100); do
  if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='qa-revision-first' AND wait_event='PgSleep')")" == t ]]; then ready=true; break; fi
  sleep .05
done
[[ "$ready" == true ]]
if db > "$workdir/loser" 2>&1 <<'SQL'
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL statement_timeout='15s';
INSERT INTO public.roleplay_qa_revisions(session_id,original_qa_id,revision,request_id,requested_by,approved_by,reason,formula_version,
 before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total)
VALUES('session-a',1,3,'00000000-0000-0000-0000-000000000004','other-requester','other-approver','Conflicting concurrent correction','roleplay-decimal-v2',
 array_fill(950,ARRAY[5]),false,9500,array_fill(970,ARRAY[5]),false,9700);
COMMIT;
SQL
then
  echo 'Concurrent stale revision accepted' >&2; exit 1
fi
grep -Eq 'Revision chain or original evidence mismatch|duplicate key value violates unique constraint' "$workdir/loser"
wait "$first"
[[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_revisions WHERE session_id='session-a'")" == 3 ]]
[[ "$(db -c "SELECT after_total FROM public.roleplay_qa_revisions WHERE session_id='session-a' AND revision=3")" == 9600 ]]
[[ "$(db -c "SELECT roleplay_revision_frozen AND total_score=80 FROM public.qa_scores WHERE id=1")" == t ]]
echo 'Isolated QA revision registry checks passed.'
