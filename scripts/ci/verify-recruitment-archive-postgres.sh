#!/usr/bin/env bash
# Only the dedicated CI database; no application URL or credentials.
set -euo pipefail
[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true ]]
: "${POSTGRES_CONTAINER:?Dedicated PostgreSQL container required}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
db() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d recruitment_archive_test "$@"
}
[[ "$(db -c 'SELECT current_database()')" == recruitment_archive_test ]]
[[ "$(db -c "SELECT to_regclass('public.recruitment_candidates') IS NULL AND to_regclass('public.recruitment_archive_events') IS NULL")" == t ]]
db <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
ALTER DEFAULT PRIVILEGES GRANT SELECT,INSERT,UPDATE,DELETE,TRUNCATE ON TABLES TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;
CREATE TABLE public.recruitment_candidates(id integer PRIMARY KEY,result_roleplay integer);
CREATE TABLE public.rbac_users(id text PRIMARY KEY,role text NOT NULL);
CREATE TABLE public.recruitment_applications(candidate_id integer PRIMARY KEY REFERENCES public.recruitment_candidates(id),status text NOT NULL);
CREATE TABLE public.roleplay_sessions(id text PRIMARY KEY,recruitment_candidate_id integer REFERENCES public.recruitment_candidates(id) ON DELETE SET NULL,status text NOT NULL);
INSERT INTO public.recruitment_candidates VALUES(1,80),(2,NULL),(3,NULL),(4,NULL),(5,NULL),(6,NULL);
INSERT INTO public.rbac_users VALUES('ci-admin','ADMIN'),('ci-holder','HOLDER');
INSERT INTO public.recruitment_applications VALUES(1,'REJECTED'),(2,'APPLIED'),(3,'HIRED'),(4,'WITHDRAWN'),(6,'EXPIRED');
INSERT INTO public.roleplay_sessions VALUES('historic',1,'EVALUATED'),('active',4,'STARTED'),('unknown',6,'UNKNOWN');
SQL
schema="$root/docs/operations/staged-sql/recruitment-archive-events.sql"
db < "$schema"
[[ "$(db -c "SELECT to_regclass('public.recruitment_archive_events') IS NULL")" == t ]]
{
python3 - "$schema" <<'PY'
import pathlib,sys
s=pathlib.Path(sys.argv[1]).read_text().rstrip()
assert s.splitlines().count('BEGIN;')==1
assert s.splitlines().count('ROLLBACK;')==1 and s.endswith('ROLLBACK;')
print(s[:-len('ROLLBACK;')])
PY
cat <<'SQL'
CREATE FUNCTION pg_temp.record_archive(c integer,v integer,op text,actor text DEFAULT 'ci-admin',k uuid DEFAULT gen_random_uuid(),why text DEFAULT 'Synthetic archive reason')
RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.recruitment_archive_events(candidate_id,expected_version,version,request_id,operation,actor_id,reason,recorded_at,db_session_role,db_effective_role)
  VALUES(c,v,999,k,op,actor,why,'2000-01-01T00:00:00Z','forged','forged')
$f$;
DO $test$
DECLARE r text; c integer; k uuid:=gen_random_uuid();
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.recruitment_archive_events'::regclass) THEN RAISE EXCEPTION 'Missing RLS'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(r,'public.recruitment_archive_events','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_function_privilege(r,'public.guard_recruitment_archive_event()','EXECUTE')
      OR has_function_privilege(r,'public.guard_recruitment_archive_history()','EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected archive ACL'; END IF;
  END LOOP;
  -- Ineligible: open, hired, active roleplay, missing application,
  -- unknown roleplay status, nonexistent candidate.
  FOREACH c IN ARRAY ARRAY[2,3,4,5,6,999] LOOP
    BEGIN
      PERFORM pg_temp.record_archive(c,0,'archive');
      RAISE EXCEPTION 'Ineligible archive accepted: %',c;
    EXCEPTION WHEN check_violation THEN NULL; END;
  END LOOP;
  BEGIN
    PERFORM pg_temp.record_archive(1,0,'archive','ci-holder');
    RAISE EXCEPTION 'Non-admin accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.record_archive(1,0,'restore');
    RAISE EXCEPTION 'Restore without archive accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.record_archive(1,0,'archive','ci-admin',gen_random_uuid(),'short');
    RAISE EXCEPTION 'Invalid reason accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;

  PERFORM pg_temp.record_archive(1,0,'archive','ci-admin',k);
  IF (SELECT version=1 AND expected_version=0 AND operation='archive'
      AND recorded_at>'2000-01-01T00:00:00Z' AND db_session_role=session_user::text AND db_effective_role=current_user::text
      FROM public.recruitment_archive_events WHERE request_id=k) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Archive metadata not stamped'; END IF;
  BEGIN
    PERFORM pg_temp.record_archive(1,0,'restore');
    RAISE EXCEPTION 'Stale restore accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.record_archive(1,1,'archive');
    RAISE EXCEPTION 'Repeated archive accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.record_archive(1,1,'restore','ci-admin',k);
    RAISE EXCEPTION 'Reused UUID accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    UPDATE public.recruitment_archive_events SET reason='Rewritten history';
    RAISE EXCEPTION 'Archive update accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.recruitment_archive_events;
    RAISE EXCEPTION 'Archive deletion accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    TRUNCATE public.recruitment_archive_events;
    RAISE EXCEPTION 'Archive truncate accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    -- Other fixture FKs are removed in this subtransaction to isolate
    -- the journal's independent deletion fence. Rollback restores them.
    DELETE FROM public.recruitment_applications WHERE candidate_id=1;
    DELETE FROM public.roleplay_sessions WHERE recruitment_candidate_id=1;
    DELETE FROM public.recruitment_candidates WHERE id=1;
    RAISE EXCEPTION 'Candidate with archive history deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.record_archive(1,1,'restore');
    RAISE SQLSTATE 'P9001' USING MESSAGE='rollback synthetic restore';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  IF (SELECT count(*) FROM public.recruitment_archive_events WHERE candidate_id=1)<>1
    THEN RAISE EXCEPTION 'Rolled-back restore persisted'; END IF;
  PERFORM pg_temp.record_archive(1,1,'restore');
  PERFORM pg_temp.record_archive(1,2,'archive');
  IF (SELECT array_agg(operation ORDER BY version) FROM public.recruitment_archive_events WHERE candidate_id=1)
      IS DISTINCT FROM ARRAY['archive','restore','archive']
    THEN RAISE EXCEPTION 'Archive transition chain mismatch'; END IF;
  IF (SELECT status FROM public.recruitment_applications WHERE candidate_id=1) IS DISTINCT FROM 'REJECTED'
    OR (SELECT result_roleplay FROM public.recruitment_candidates WHERE id=1) IS DISTINCT FROM 80
    OR (SELECT recruitment_candidate_id=1 AND status='EVALUATED' FROM public.roleplay_sessions WHERE id='historic') IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Archive changed historical evidence'; END IF;
END
$test$;
ROLLBACK;
SQL
} | db
[[ "$(db -c "SELECT to_regclass('public.recruitment_archive_events') IS NULL")" == t ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_candidates")" == 6 ]]
echo 'Isolated archive journal, transitions, immutability and evidence checks passed.'
