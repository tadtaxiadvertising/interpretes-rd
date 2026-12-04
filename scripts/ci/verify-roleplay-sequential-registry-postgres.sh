#!/usr/bin/env bash
# Dedicated disposable service only; never reads DATABASE_URL or credentials.
set -euo pipefail
: "${POSTGRES_CONTAINER:?Dedicated PostgreSQL service container required}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
db() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d roleplay_sequential_test "$@"
}
[[ "$(db -c 'SELECT current_database()')" == roleplay_sequential_test ]]
[[ "$(db -c "SELECT to_regclass('public.roleplay_sessions') IS NULL AND to_regclass('public.roleplay_projects') IS NULL")" == t ]]
db <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE TABLE public.recruitment_candidates(id integer PRIMARY KEY);
CREATE TABLE public.interpreters(id integer PRIMARY KEY);
CREATE TABLE public.roleplay_sessions (
  id text PRIMARY KEY,
  recruitment_candidate_id integer REFERENCES public.recruitment_candidates(id) ON DELETE SET NULL,
  interpreter_id integer REFERENCES public.interpreters(id) ON DELETE SET NULL,
  status text NOT NULL
);
CREATE UNIQUE INDEX roleplay_candidate_active_session_key
ON public.roleplay_sessions(recruitment_candidate_id)
WHERE recruitment_candidate_id IS NOT NULL AND status IN ('DRAFT','INVITED','STARTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW');
INSERT INTO public.recruitment_candidates VALUES (1),(2),(3);
INSERT INTO public.interpreters VALUES (1),(2);
INSERT INTO public.roleplay_sessions VALUES
 ('legacy',NULL,1,'DRAFT'),('c1',1,1,'EVALUATED'),('c1b',1,NULL,'DRAFT'),
 ('c2',2,NULL,'DRAFT'),('i1',NULL,1,'DRAFT'),('i1b',NULL,1,'DRAFT'),
 ('race1',3,NULL,'EVALUATED'),('race2',3,NULL,'DRAFT');
ALTER DEFAULT PRIVILEGES GRANT SELECT,INSERT,UPDATE,DELETE,TRUNCATE ON TABLES TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;
SQL
schema="$root/docs/operations/staged-sql/roleplay-sequential-registry.sql"
db < "$schema"
[[ "$(db -c "SELECT to_regclass('public.roleplay_projects') IS NULL AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='roleplay_sessions' AND column_name='sequential_owner_key')")" == t ]]
# The only committed copy is inside the synthetic service. Require exactly one final rollback.
python3 - "$schema" <<'PY' | db
import pathlib, re, sys
s = pathlib.Path(sys.argv[1]).read_text().rstrip()
assert len(re.findall(r'^BEGIN;$',s,re.M)) == 1
assert len(re.findall(r'^ROLLBACK;$',s,re.M)) == 1 and s.endswith('ROLLBACK;')
print(s[:-len('ROLLBACK;')] + 'COMMIT;')
PY
db <<'SQL'
DO $test$
DECLARE role_name text; table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['roleplay_projects','roleplay_project_versions','roleplay_project_parts','roleplay_project_assignments'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=('public.'||table_name)::regclass) THEN RAISE EXCEPTION 'RLS missing'; END IF;
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_table_privilege(role_name,'public.'||table_name,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN RAISE EXCEPTION 'Unexpected grants'; END IF;
    END LOOP;
  END LOOP;
END
$test$;
INSERT INTO public.roleplay_projects(id,created_by) VALUES ('00000000-0000-0000-0000-000000000001','ci');
INSERT INTO public.roleplay_project_versions(id,project_id,version_number,part_count,manifest_digest) VALUES
 ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001',1,2,repeat('a',64)),
 ('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000001',2,1,repeat('b',64));
INSERT INTO public.roleplay_project_parts VALUES ('00000000-0000-0000-0000-000000000011',1,repeat('c',64));
DO $test$
BEGIN
  BEGIN
    UPDATE public.roleplay_project_versions SET sealed=true WHERE version_number=1;
    RAISE EXCEPTION 'Incomplete version sealed';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_project_parts VALUES ('00000000-0000-0000-0000-000000000011',3,repeat('d',64));
    RAISE EXCEPTION 'Out of range part accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_project_assignments(session_id,version_id,part_number,part_digest,candidate_id)
      VALUES ('c1','00000000-0000-0000-0000-000000000011',1,repeat('c',64),1);
    RAISE EXCEPTION 'Unsealed assignment accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END
$test$;
INSERT INTO public.roleplay_project_parts VALUES ('00000000-0000-0000-0000-000000000011',2,repeat('d',64));
UPDATE public.roleplay_project_versions SET sealed=true WHERE version_number=1;
INSERT INTO public.roleplay_project_assignments(session_id,version_id,part_number,part_digest,candidate_id) VALUES
 ('c1','00000000-0000-0000-0000-000000000011',1,repeat('c',64),1),
 ('c2','00000000-0000-0000-0000-000000000011',1,repeat('c',64),2);
INSERT INTO public.roleplay_project_assignments(session_id,version_id,part_number,part_digest,interpreter_id) VALUES
 ('i1','00000000-0000-0000-0000-000000000011',1,repeat('c',64),1);
DO $test$
BEGIN
  BEGIN
    UPDATE public.roleplay_project_versions SET sealed=false WHERE version_number=1;
    RAISE EXCEPTION 'Unsealed version';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.roleplay_project_parts WHERE part_number=1;
    RAISE EXCEPTION 'Part deleted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_project_parts SET part_digest=repeat('e',64) WHERE part_number=1;
    RAISE EXCEPTION 'Part modified';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_project_parts VALUES ('00000000-0000-0000-0000-000000000011',2,repeat('e',64));
    RAISE EXCEPTION 'Sealed version accepted part';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_project_assignments(session_id,version_id,part_number,part_digest,candidate_id)
      VALUES ('c1b','00000000-0000-0000-0000-000000000011',1,repeat('c',64),1);
    RAISE EXCEPTION 'Duplicate assignment';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_project_assignments(session_id,version_id,part_number,part_digest,candidate_id)
      VALUES ('c1b','00000000-0000-0000-0000-000000000011',2,repeat('e',64),1);
    RAISE EXCEPTION 'Wrong digest accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_project_assignments(session_id,version_id,part_number,part_digest,interpreter_id)
      VALUES ('c1','00000000-0000-0000-0000-000000000011',2,repeat('d',64),1);
    RAISE EXCEPTION 'Candidate precedence bypassed';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_sessions SET recruitment_candidate_id=NULL WHERE id='c1';
    RAISE EXCEPTION 'Candidate ownership detached';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_sessions SET interpreter_id=2 WHERE id='i1';
    RAISE EXCEPTION 'Interpreter ownership changed';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.roleplay_sessions WHERE id='c1';
    RAISE EXCEPTION 'Bound session deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.recruitment_candidates WHERE id=1;
    RAISE EXCEPTION 'Bound candidate deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_sessions VALUES ('duplicate-active',2,NULL,'DRAFT');
    RAISE EXCEPTION 'Existing active-session index bypassed';
  EXCEPTION WHEN unique_violation THEN NULL; END;
END
$test$;
-- Normal legacy edits remain possible; provisional interpreter link does not change candidate ownership.
UPDATE public.roleplay_sessions SET status='SUBMITTED',interpreter_id=2 WHERE id='legacy';
UPDATE public.roleplay_sessions SET interpreter_id=NULL WHERE id='c1';
INSERT INTO public.roleplay_project_parts VALUES ('00000000-0000-0000-0000-000000000012',1,repeat('e',64));
UPDATE public.roleplay_project_versions SET sealed=true WHERE version_number=2;
SQL
workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
# Two independent transactions compete for the same candidate/version/part.
# Different sessions and one unique index; exactly one wins.
race_insert() {
  db -c "BEGIN; SET LOCAL lock_timeout='10s'; INSERT INTO public.roleplay_project_assignments(session_id,version_id,part_number,part_digest,candidate_id) VALUES ('$1','00000000-0000-0000-0000-000000000012',1,repeat('e',64),3) ON CONFLICT DO NOTHING RETURNING session_id; SELECT pg_sleep(1); COMMIT;"
}
race_insert race1 > "$workdir/first" &
first=$!
race_insert race2 > "$workdir/second" &
second=$!
wait "$first"
wait "$second"
[[ "$(cat "$workdir/first" "$workdir/second" | grep -Ec '^race[12]$')" == 1 ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_project_assignments WHERE candidate_id=3")" == 1 ]]
echo 'Isolated sequential registry PostgreSQL checks passed.'
