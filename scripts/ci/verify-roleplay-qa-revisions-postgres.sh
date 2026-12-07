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
       OR has_function_privilege(r,'public.freeze_roleplay_revision_original()','EXECUTE')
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
-- A conflict on a global request UUID must not freeze a different original.
-- The BEFORE guard accepts this session and first revision, but the actual
-- INSERT is skipped. Verify no hidden mutation survives the statement.
INSERT INTO public.qa_scores(id,production_log_id,critical_error,protocol_score,interpretation_score,language_score,service_score,technical_score,total_score)
VALUES(5,NULL,false,8,8,8,8,8,80);
INSERT INTO public.roleplay_sessions(id,status,qa_score_id) VALUES('session-conflict','EVALUATED',5);
DO $test$
DECLARE inserted integer;
BEGIN
  INSERT INTO public.roleplay_qa_revisions(session_id,original_qa_id,revision,request_id,requested_by,approved_by,
    reason,formula_version,before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total)
  VALUES('session-conflict',5,1,'00000000-0000-0000-0000-000000000001','requester','approver',
    'Synthetic conflict regression','roleplay-decimal-v2',array_fill(800,ARRAY[5]),false,8000,array_fill(900,ARRAY[5]),false,9000)
  ON CONFLICT(request_id) DO NOTHING;
  GET DIAGNOSTICS inserted=ROW_COUNT;
  IF inserted<>0 OR EXISTS(SELECT 1 FROM public.roleplay_qa_revisions WHERE session_id='session-conflict')
    OR (SELECT NOT roleplay_revision_frozen AND total_score=80 FROM public.qa_scores WHERE id=5) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Skipped insertion changed original QA'; END IF;
END
$test$;
-- Simulate a later BEFORE UPDATE trigger rewriting the proposed freeze.
-- The final-row guard must detect the change and roll back the revision.
CREATE FUNCTION public.ci_rewrite_freeze() RETURNS trigger LANGUAGE plpgsql AS $fixture$
BEGIN
  IF NEW.id=5 AND NEW.roleplay_revision_frozen AND NOT OLD.roleplay_revision_frozen THEN
    NEW.total_score:=81;
  END IF;
  RETURN NEW;
END
$fixture$;
CREATE TRIGGER zz_ci_rewrite_freeze BEFORE UPDATE ON public.qa_scores
  FOR EACH ROW EXECUTE FUNCTION public.ci_rewrite_freeze();
DO $test$
BEGIN
  BEGIN
    PERFORM pg_temp.add_revision('session-conflict',5,1,'00000000-0000-0000-0000-000000000005',800,900);
    RAISE EXCEPTION 'Freeze with altered original accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_revisions WHERE session_id='session-conflict')
    OR (SELECT NOT roleplay_revision_frozen AND total_score=80 FROM public.qa_scores WHERE id=5) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Failed freeze left partial state'; END IF;
END
$test$;
DROP TRIGGER zz_ci_rewrite_freeze ON public.qa_scores;
DROP FUNCTION public.ci_rewrite_freeze();
-- No revision was created; clean up only this synthetic fixture.
DELETE FROM public.roleplay_sessions WHERE id='session-conflict';
DELETE FROM public.qa_scores WHERE id=5;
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
# Execute the exact application query rather than copying its SQL into a test.
# Extend the disposable minimal fixture with the reader's actual columns.
db <<'SQL'
ALTER TABLE public.roleplay_sessions ADD COLUMN recruitment_candidate_id integer;
ALTER TABLE public.roleplay_sessions ADD COLUMN evaluator_id text;
ALTER TABLE public.roleplay_sessions ADD COLUMN evaluated_at timestamptz;
UPDATE public.roleplay_sessions SET recruitment_candidate_id=5,evaluator_id='synthetic-reviewer',evaluated_at=now() WHERE id='session-a';
UPDATE public.roleplay_sessions SET recruitment_candidate_id=6,evaluator_id='synthetic-reviewer',evaluated_at=now() WHERE id='session-b';
INSERT INTO public.qa_scores(id,production_log_id,critical_error,protocol_score,interpretation_score,language_score,service_score,technical_score,total_score)
VALUES (4,NULL,false,8,8,8,8,8,80);
INSERT INTO public.roleplay_sessions(id,status,qa_score_id,recruitment_candidate_id,evaluator_id,evaluated_at)
VALUES ('session-unrevised','EVALUATED',4,5,'synthetic-reviewer',now());
SQL
python3 - "$root/src/lib/roleplay/qa-revision-read.ts" <<'PY' | db
import pathlib,re,sys
source=pathlib.Path(sys.argv[1]).read_text()
matches=re.findall(r'\$queryRaw<ReadRow\[\]>`([\s\S]*?)`',source)
assert len(matches)==1
params=[]
def substitute(match):
    params.append(match.group(1))
    return chr(36)+str(len(params))
query=re.sub(r'\$\{([^}]+)\}',substitute,matches[0])
assert params==['MAX_REVISIONS + 1','sessionId','candidateId']
# SECURITY INVOKER is essential: the query must see the caller's RLS state.
print('CREATE FUNCTION public.ci_read_revision_snapshot(integer,text,integer) RETURNS SETOF jsonb LANGUAGE sql SECURITY INVOKER AS $fixture$ SELECT to_jsonb(snapshot) FROM ('+query+') snapshot $fixture$;')
PY
db <<'SQL'
DO $test$
DECLARE result jsonb;
BEGIN
  SELECT * INTO STRICT result FROM public.ci_read_revision_snapshot(1001,'session-a',5);
  IF result->>'revisionCount' IS DISTINCT FROM '3' OR result->>'lastRevision' IS DISTINCT FROM '3'
     OR result->>'total' IS DISTINCT FROM '8000' OR result->>'frozen' IS DISTINCT FROM 'true'
     OR jsonb_array_length(result->'revisions') IS DISTINCT FROM 3
     OR result->'revisions'->2->'after'->>'total' IS DISTINCT FROM '9600'
     OR result->'revisions'->0->>'revision' IS DISTINCT FROM '1'
     OR result->'revisions'->1->>'revision' IS DISTINCT FROM '2'
     OR result->'revisions'->2->>'revision' IS DISTINCT FROM '3'
     OR result->'dimensions' IS DISTINCT FROM '[800,800,800,800,800]'::jsonb THEN
    RAISE EXCEPTION 'Exact reader snapshot mismatch';
  END IF;
  IF EXISTS(SELECT 1 FROM public.ci_read_revision_snapshot(1001,'session-a',6)) THEN
    RAISE EXCEPTION 'Foreign owner visible';
  END IF;
  SELECT * INTO STRICT result FROM public.ci_read_revision_snapshot(1,'session-a',5);
  IF result->>'revisionCount' IS DISTINCT FROM '3' OR result->>'lastRevision' IS DISTINCT FROM '3'
     OR jsonb_array_length(result->'revisions') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Independent cardinality did not reveal truncated history';
  END IF;
END
$test$;
-- A role with partial history visibility must fail closed, even when its
-- visible count and prefix would otherwise look internally consistent.
CREATE ROLE ci_revision_reader NOLOGIN;
GRANT USAGE ON SCHEMA public TO ci_revision_reader;
GRANT SELECT ON public.roleplay_sessions,public.qa_scores,public.roleplay_qa_revisions TO ci_revision_reader;
GRANT EXECUTE ON FUNCTION public.ci_read_revision_snapshot(integer,text,integer) TO ci_revision_reader;
CREATE POLICY ci_revision_prefix ON public.roleplay_qa_revisions FOR SELECT TO ci_revision_reader USING (revision=1);
SET ROLE ci_revision_reader;
DO $test$
BEGIN
  IF (SELECT count(*) FROM public.roleplay_qa_revisions)<>1 THEN
    RAISE EXCEPTION 'Partial visibility fixture not active';
  END IF;
  IF EXISTS(SELECT 1 FROM public.ci_read_revision_snapshot(1001,'session-a',5)) THEN
    RAISE EXCEPTION 'Reader accepted a potentially truncated RLS history';
  END IF;
END
$test$;
RESET ROLE;
-- Removing SELECT entirely must produce an error, not a baseline fallback.
REVOKE SELECT ON public.roleplay_qa_revisions FROM ci_revision_reader;
SET ROLE ci_revision_reader;
DO $test$
BEGIN
  BEGIN
    PERFORM public.ci_read_revision_snapshot(1001,'session-a',5);
    RAISE EXCEPTION 'Reader accepted missing history permission';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END
$test$;
RESET ROLE;
SQL
# Extend only the disposable fixture for persisted eligibility. Explicitly
# mark the newer individual session as not requiring bilingual opening.
db <<'SQL'
ALTER TABLE public.roleplay_sessions ADD COLUMN created_at timestamptz;
ALTER TABLE public.roleplay_sessions ADD COLUMN base_audio_url text;
ALTER TABLE public.roleplay_sessions ADD COLUMN base_audio_path text;
ALTER TABLE public.roleplay_sessions ADD COLUMN requires_bilingual_opening boolean;
CREATE TABLE public.roleplay_scenarios(id text PRIMARY KEY, session_id text NOT NULL REFERENCES public.roleplay_sessions(id), base_audio_url text);
UPDATE public.roleplay_sessions SET created_at='2026-11-02T00:00:00Z',requires_bilingual_opening=false,base_audio_url='https://example.invalid/base.wav' WHERE id='session-a';
UPDATE public.roleplay_sessions SET created_at='2026-11-01T00:00:00Z',requires_bilingual_opening=false,base_audio_url='https://example.invalid/base.wav' WHERE id='session-unrevised';
INSERT INTO public.roleplay_scenarios VALUES ('scenario-a','session-a','https://example.invalid/base.wav');
SQL
# Independent staged entitlement registry; no real actor or credential.
db <<'SQL'
CREATE TABLE public.rbac_users(id text PRIMARY KEY, role text NOT NULL);
CREATE TABLE public.recruitment_candidates(id integer PRIMARY KEY,result_roleplay integer);
INSERT INTO public.recruitment_candidates(id) VALUES(5),(6);
-- Mirror the production schema's SET NULL candidate relation in this
-- disposable fixture so the deletion guard is exercised against a real FK.
ALTER TABLE public.roleplay_sessions ADD CONSTRAINT ci_roleplay_candidate_fk
  FOREIGN KEY(recruitment_candidate_id) REFERENCES public.recruitment_candidates(id) ON DELETE SET NULL;
INSERT INTO public.rbac_users VALUES ('ci-requester','ADMIN'),('ci-approver','ADMIN'),('ci-generic','ADMIN'),('ci-holder','HOLDER');
SQL
actor_schema="$root/docs/operations/staged-sql/roleplay-qa-actor-permissions.sql"
db < "$actor_schema"
[[ "$(db -c "SELECT to_regclass('public.roleplay_qa_actor_permissions') IS NULL AND to_regclass('public.roleplay_qa_candidate_permissions') IS NULL AND to_regclass('public.roleplay_qa_grant_epoch_seq') IS NULL AND to_regprocedure('public.invalidate_qa_epoch_on_role_loss()') IS NULL AND to_regclass('public.roleplay_qa_permission_events') IS NULL AND to_regclass('public.roleplay_qa_permission_events_event_id_seq') IS NULL AND to_regprocedure('public.record_qa_permission_event()') IS NULL")" == t ]]
python3 - "$actor_schema" <<'PY' | db
import pathlib,sys
s=pathlib.Path(sys.argv[1]).read_text().rstrip()
assert s.splitlines().count('BEGIN;') == 1
assert s.splitlines().count('ROLLBACK;') == 1 and s.endswith('ROLLBACK;')
print(s[:-len('ROLLBACK;')]+'COMMIT;')
PY
db <<'SQL'
DO $test$
DECLARE r text;
BEGIN
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_actor_permissions)
    OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.roleplay_qa_actor_permissions'::regclass)
  THEN RAISE EXCEPTION 'Entitlements must start empty and private'; END IF;
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_permission_events)
    OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.roleplay_qa_permission_events'::regclass)
    THEN RAISE EXCEPTION 'Permission audit must start empty and private'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(r,'public.roleplay_qa_actor_permissions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      THEN RAISE EXCEPTION 'Unexpected entitlement ACL'; END IF;
    IF has_sequence_privilege(r,'public.roleplay_qa_grant_epoch_seq','USAGE,SELECT,UPDATE')
      OR has_function_privilege(r,'public.issue_qa_grant_epoch()','EXECUTE')
      OR has_function_privilege(r,'public.bind_qa_candidate_grant_epoch()','EXECUTE')
      OR has_function_privilege(r,'public.invalidate_qa_epoch_on_role_loss()','EXECUTE')
      THEN RAISE EXCEPTION 'Unexpected epoch ACL'; END IF;
    IF has_table_privilege(r,'public.roleplay_qa_permission_events','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_sequence_privilege(r,'public.roleplay_qa_permission_events_event_id_seq','USAGE,SELECT,UPDATE')
      OR has_function_privilege(r,'public.record_qa_permission_event()','EXECUTE')
      OR has_function_privilege(r,'public.guard_qa_permission_event_history()','EXECUTE')
      THEN RAISE EXCEPTION 'Unexpected permission audit ACL'; END IF;
  END LOOP;
END
$test$;
INSERT INTO public.roleplay_qa_actor_permissions(actor_id,duty) VALUES
 ('ci-requester','request'),('ci-approver','approve'),('ci-holder','approve');
DO $test$
BEGIN
  BEGIN
    INSERT INTO public.roleplay_qa_actor_permissions(actor_id,duty) VALUES ('ci-requester','approve');
    RAISE EXCEPTION 'Dual duty allowed';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_actor_permissions(actor_id,duty) VALUES ('ci-generic','both');
    RAISE EXCEPTION 'Invalid duty allowed';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_actor_permissions(actor_id,duty) VALUES ('unknown','request');
    RAISE EXCEPTION 'Unknown identity allowed';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END
$test$;
SQL
python3 - "$root/src/lib/roleplay/qa-revision-actor-authorization.ts" <<'PY' | db
import pathlib,re,sys
source=pathlib.Path(sys.argv[1]).read_text()
matches=re.findall(r'\$queryRaw<PermissionRow\[\]>\x60([\s\S]*?)\x60',source)
assert len(matches)==1
params=[]
def substitute(match):
    params.append(match.group(1))
    return chr(36)+str(len(params))
query=re.sub(r'\$\{([^}]+)\}',substitute,matches[0])
assert params==['actor.id','duty']
print('CREATE FUNCTION public.ci_qa_actor_permission(text,text) RETURNS SETOF jsonb LANGUAGE sql SECURITY INVOKER AS $fixture$ SELECT to_jsonb(p) FROM ('+query+') p $fixture$;')
PY
db <<'SQL'
DO $test$
DECLARE result jsonb;
BEGIN
  SELECT * INTO STRICT result FROM public.ci_qa_actor_permission('ci-requester','request');
  IF result->>'actorId' IS DISTINCT FROM 'ci-requester' OR result->>'duty' IS DISTINCT FROM 'request'
    THEN RAISE EXCEPTION 'Requester entitlement mismatch'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.ci_qa_actor_permission('ci-approver','approve'))
     OR EXISTS(SELECT 1 FROM public.ci_qa_actor_permission('ci-requester','approve'))
     OR EXISTS(SELECT 1 FROM public.ci_qa_actor_permission('ci-generic','request'))
     OR EXISTS(SELECT 1 FROM public.ci_qa_actor_permission('ci-holder','approve'))
     THEN RAISE EXCEPTION 'Incorrect dedicated authorization'; END IF;
  UPDATE public.rbac_users SET role='HOLDER' WHERE id='ci-requester';
  IF EXISTS(SELECT 1 FROM public.ci_qa_actor_permission('ci-requester','request'))
    THEN RAISE EXCEPTION 'Demoted actor still authorized'; END IF;
END
$test$;
GRANT SELECT ON public.rbac_users,public.roleplay_qa_actor_permissions TO ci_revision_reader;
GRANT EXECUTE ON FUNCTION public.ci_qa_actor_permission(text,text) TO ci_revision_reader;
CREATE POLICY ci_actor_read ON public.roleplay_qa_actor_permissions FOR SELECT TO ci_revision_reader USING (true);
SET ROLE ci_revision_reader;
DO $test$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.roleplay_qa_actor_permissions WHERE actor_id='ci-approver')
     THEN RAISE EXCEPTION 'RLS fixture not active'; END IF;
  IF EXISTS(SELECT 1 FROM public.ci_qa_actor_permission('ci-approver','approve'))
     THEN RAISE EXCEPTION 'RLS-filtered actor registry accepted'; END IF;
END
$test$;
RESET ROLE;
SQL
# Check the exact application scope query, with candidate/duty/identity
# mismatches, live revocations, and partially visible RLS.
python3 - "$root/src/lib/roleplay/qa-revision-candidate-scope.ts" <<'PY' | db
import pathlib,re,sys
source=pathlib.Path(sys.argv[1]).read_text()
matches=re.findall(r'\$queryRaw<ScopeRow\[\]>\x60([\s\S]*?)\x60',source)
assert len(matches)==1
params=[]
def substitute(match):
    params.append(match.group(1))
    return chr(36)+str(len(params))
query=re.sub(r'\$\{([^}]+)\}',substitute,matches[0])
assert params==['actorId','duty','sessionId','candidateId']
print('CREATE FUNCTION public.ci_qa_candidate_scope(text,text,text,integer) RETURNS SETOF jsonb LANGUAGE sql SECURITY INVOKER AS $fixture$ SELECT to_jsonb(p) FROM ('+query+') p $fixture$;')
PY
db <<'SQL'
DO $test$
DECLARE r text;
BEGIN
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_candidate_permissions)
    OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.roleplay_qa_candidate_permissions'::regclass)
    THEN RAISE EXCEPTION 'Candidate grants must start empty and private'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(r,'public.roleplay_qa_candidate_permissions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      THEN RAISE EXCEPTION 'Unexpected candidate grant ACL'; END IF;
  END LOOP;
END
$test$;
UPDATE public.rbac_users SET role='ADMIN' WHERE id='ci-requester';
INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty)
VALUES('ci-requester',5,'request');
DO $test$
DECLARE result jsonb; prior_epoch bigint; renewed_epoch bigint;
BEGIN
  BEGIN
    INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-holder',5,'approve');
    RAISE EXCEPTION 'Nonadmin candidate grant accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-generic',5,'request');
    RAISE EXCEPTION 'Candidate grant without global duty accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  SELECT grant_epoch INTO STRICT prior_epoch FROM public.roleplay_qa_actor_permissions WHERE actor_id='ci-requester';
  SELECT * INTO STRICT result FROM public.ci_qa_candidate_scope('ci-requester','request','session-a',5);
  IF result IS DISTINCT FROM '{"actorId":"ci-requester","candidateId":5,"sessionId":"session-a","duty":"request"}'::jsonb
    THEN RAISE EXCEPTION 'Candidate grant mismatch'; END IF;
  IF EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-requester','request','session-b',6))
    OR EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-requester','request','session-b',5))
    OR EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-requester','approve','session-a',5))
    OR EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-approver','approve','session-a',5))
    OR EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-holder','approve','session-a',5))
    OR EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-generic','request','session-a',5))
    THEN RAISE EXCEPTION 'Unauthorized candidate scope accepted'; END IF;
  UPDATE public.roleplay_qa_actor_permissions SET duty='approve' WHERE actor_id='ci-requester';
  IF EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-requester','request','session-a',5))
    OR EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-requester','approve','session-a',5))
    THEN RAISE EXCEPTION 'Changed duty inherited candidate scope'; END IF;
  UPDATE public.roleplay_qa_actor_permissions SET duty='request' WHERE actor_id='ci-requester';
  IF EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-requester','request','session-a',5))
    THEN RAISE EXCEPTION 'Restored duty reactivated old candidate scope'; END IF;
  SELECT grant_epoch INTO STRICT renewed_epoch FROM public.roleplay_qa_actor_permissions WHERE actor_id='ci-requester';
  IF renewed_epoch<=prior_epoch THEN RAISE EXCEPTION 'Grant epoch was reused'; END IF;
  BEGIN
    UPDATE public.roleplay_qa_candidate_permissions SET grant_epoch=renewed_epoch WHERE actor_id='ci-requester';
    RAISE EXCEPTION 'Old scope restamped';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty,grant_epoch)
    VALUES('ci-requester',5,'request',prior_epoch);
  IF NOT EXISTS(SELECT 1 FROM public.roleplay_qa_candidate_permissions WHERE actor_id='ci-requester' AND grant_epoch=renewed_epoch)
    THEN RAISE EXCEPTION 'Candidate grant accepted client epoch'; END IF;
  UPDATE public.rbac_users SET role='HOLDER' WHERE id='ci-requester';
  UPDATE public.rbac_users SET role='ADMIN' WHERE id='ci-requester';
  IF EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-requester','request','session-a',5))
    THEN RAISE EXCEPTION 'Role restoration reactivated old scope'; END IF;
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-requester',5,'request');
  DELETE FROM public.roleplay_qa_actor_permissions WHERE actor_id='ci-requester';
  INSERT INTO public.roleplay_qa_actor_permissions(actor_id,duty) VALUES('ci-requester','request');
  IF EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-requester','request','session-a',5))
    THEN RAISE EXCEPTION 'Recreated duty reactivated old scope'; END IF;
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-requester',5,'request');
  DELETE FROM public.roleplay_qa_candidate_permissions WHERE actor_id='ci-requester' AND candidate_id=5;
  IF EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-requester','request','session-a',5))
    THEN RAISE EXCEPTION 'Revoked candidate scope accepted'; END IF;
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-requester',5,'request');
END
$test$;
GRANT SELECT ON public.roleplay_qa_candidate_permissions,public.recruitment_candidates TO ci_revision_reader;
GRANT EXECUTE ON FUNCTION public.ci_qa_candidate_scope(text,text,text,integer) TO ci_revision_reader;
CREATE POLICY ci_candidate_scope_read ON public.roleplay_qa_candidate_permissions FOR SELECT TO ci_revision_reader USING (true);
SET ROLE ci_revision_reader;
DO $test$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.roleplay_qa_candidate_permissions WHERE actor_id='ci-requester')
    THEN RAISE EXCEPTION 'Candidate RLS fixture not visible'; END IF;
  IF EXISTS(SELECT 1 FROM public.ci_qa_candidate_scope('ci-requester','request','session-a',5))
    THEN RAISE EXCEPTION 'RLS-filtered candidate scope accepted'; END IF;
END
$test$;
RESET ROLE;
SQL
# Permission mutations and their evidence are atomic. Use a spare identity
# in a rolled-back transaction so the existing revision pilot is unchanged.
audit_before="$(db -c 'SELECT count(*) FROM public.roleplay_qa_permission_events')"
db <<'SQL'
BEGIN;
DO $test$
DECLARE first_epoch bigint; second_epoch bigint; initial_count bigint;
  issued_grant bigint;
BEGIN
  SELECT count(*) INTO initial_count FROM public.roleplay_qa_permission_events;
  INSERT INTO public.roleplay_qa_actor_permissions(actor_id,duty) VALUES('ci-generic','request')
    RETURNING grant_epoch INTO first_epoch;
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty,grant_id) VALUES('ci-generic',5,'request',1) RETURNING grant_id INTO issued_grant;
  IF issued_grant=1 THEN RAISE EXCEPTION 'Caller supplied grant identity accepted'; END IF;
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-generic',5,'request') ON CONFLICT DO NOTHING;
  INSERT INTO public.roleplay_qa_actor_permissions(actor_id,duty) VALUES('ci-generic','request') ON CONFLICT DO NOTHING;
  IF (SELECT count(*) FROM public.roleplay_qa_permission_events)<>initial_count+2 THEN
    RAISE EXCEPTION 'Skipped conflict recorded a permission event'; END IF;
  BEGIN
    INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-generic',6,'approve');
    RAISE EXCEPTION 'Unauthorized grant succeeded';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF (SELECT count(*) FROM public.roleplay_qa_permission_events)<>initial_count+2 THEN
    RAISE EXCEPTION 'Failed grant recorded a permission event'; END IF;
  DELETE FROM public.roleplay_qa_candidate_permissions WHERE actor_id='ci-generic' AND candidate_id=5;
  UPDATE public.roleplay_qa_actor_permissions SET duty='approve' WHERE actor_id='ci-generic'
    RETURNING grant_epoch INTO second_epoch;
  DELETE FROM public.roleplay_qa_actor_permissions WHERE actor_id='ci-generic';
  IF (SELECT count(*) FROM public.roleplay_qa_permission_events)<>initial_count+5 THEN
    RAISE EXCEPTION 'Permission event cardinality mismatch'; END IF;
  IF (SELECT jsonb_agg(jsonb_build_array(scope,operation,candidate_id,before_duty,before_epoch,after_duty,after_epoch) ORDER BY event_id)
    FROM public.roleplay_qa_permission_events WHERE actor_id='ci-generic') IS DISTINCT FROM
    jsonb_build_array(
      jsonb_build_array('global','grant',NULL,NULL,NULL,'request',first_epoch),
      jsonb_build_array('candidate','grant',5,NULL,NULL,'request',first_epoch),
      jsonb_build_array('candidate','revoke',5,'request',first_epoch,NULL,NULL),
      jsonb_build_array('global','rotate',NULL,'request',first_epoch,'approve',second_epoch),
      jsonb_build_array('global','revoke',NULL,'approve',second_epoch,NULL,NULL))
    THEN RAISE EXCEPTION 'Permission event content mismatch'; END IF;
  IF (SELECT count(*) FROM public.roleplay_qa_permission_events WHERE actor_id='ci-generic' AND scope='candidate'
    AND ((operation='grant' AND after_grant_id=issued_grant AND before_grant_id IS NULL)
      OR (operation='revoke' AND before_grant_id=issued_grant AND after_grant_id IS NULL)))<>2
    THEN RAISE EXCEPTION 'Permission audit grant identity mismatch'; END IF;
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_permission_events WHERE actor_id='ci-generic'
    AND (db_session_role<>session_user::text OR db_effective_role<>current_user::text OR NOT isfinite(recorded_at)))
    THEN RAISE EXCEPTION 'Permission event database identity mismatch'; END IF;
  BEGIN
    UPDATE public.roleplay_qa_permission_events SET actor_id='changed' WHERE actor_id='ci-generic';
    RAISE EXCEPTION 'Audit update succeeded';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'QA permission audit history is append-only' THEN RAISE; END IF;
  END;
  BEGIN
    DELETE FROM public.roleplay_qa_permission_events WHERE actor_id='ci-generic';
    RAISE EXCEPTION 'Audit delete succeeded';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'QA permission audit history is append-only' THEN RAISE; END IF;
  END;
  BEGIN
    TRUNCATE public.roleplay_qa_permission_events;
    RAISE EXCEPTION 'Audit truncate succeeded';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'QA permission audit history is append-only' THEN RAISE; END IF;
  END;
  BEGIN
    TRUNCATE public.roleplay_qa_candidate_permissions;
    RAISE EXCEPTION 'Candidate grant truncate succeeded';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'QA permission audit history is append-only' THEN RAISE; END IF;
  END;
  BEGIN
    TRUNCATE public.roleplay_qa_actor_permissions;
    RAISE EXCEPTION 'Global grant truncate succeeded';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'QA permission audit history is append-only' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.roleplay_qa_permission_events)<>initial_count+5 THEN
    RAISE EXCEPTION 'Rejected history mutation changed event count'; END IF;
  -- Role demotion uses the same global rotation audit path.
  INSERT INTO public.roleplay_qa_actor_permissions(actor_id,duty) VALUES('ci-generic','request')
    RETURNING grant_epoch INTO first_epoch;
  UPDATE public.rbac_users SET role='HOLDER' WHERE id='ci-generic';
  SELECT grant_epoch INTO STRICT second_epoch FROM public.roleplay_qa_actor_permissions WHERE actor_id='ci-generic';
  IF NOT EXISTS(SELECT 1 FROM public.roleplay_qa_permission_events WHERE actor_id='ci-generic' AND operation='rotate'
    AND before_epoch=first_epoch AND after_epoch=second_epoch AND before_duty='request' AND after_duty='request')
    THEN RAISE EXCEPTION 'Role demotion rotation not recorded'; END IF;
END
$test$;
ROLLBACK;
SQL
[[ "$(db -c 'SELECT count(*) FROM public.roleplay_qa_permission_events')" == "$audit_before" ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_actor_permissions WHERE actor_id='ci-generic'")" == 0 ]]
echo 'Isolated permission audit integrity and rollback checks passed.'
# Grant the reviewer candidate scope only after negative scope tests.
db -c "INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-approver',5,'approve')"
# Review artifact schema: no actual approval or revision writes outside CI.
approval_schema="$root/docs/operations/staged-sql/roleplay-qa-correction-approvals.sql"
db < "$approval_schema"
[[ "$(db -c "SELECT to_regclass('public.roleplay_qa_correction_requests') IS NULL AND to_regclass('public.roleplay_qa_correction_approvals') IS NULL AND to_regclass('public.roleplay_qa_correction_lifecycle') IS NULL AND to_regclass('public.roleplay_qa_correction_cancellations') IS NULL AND to_regclass('public.roleplay_qa_correction_rejections') IS NULL")" == t ]]
python3 - "$approval_schema" <<'PY' | db
import pathlib,sys
s=pathlib.Path(sys.argv[1]).read_text().rstrip()
assert s.splitlines().count('BEGIN;') == 1
assert s.splitlines().count('ROLLBACK;') == 1 and s.endswith('ROLLBACK;')
print(s[:-len('ROLLBACK;')]+'COMMIT;')
PY
db <<'SQL'
UPDATE public.rbac_users SET role='ADMIN' WHERE id='ci-requester';
DO $test$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roleplay_qa_correction_requests','roleplay_qa_correction_approvals','roleplay_qa_correction_lifecycle','roleplay_qa_correction_cancellations','roleplay_qa_correction_rejections'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass('public.'||t))
      THEN RAISE EXCEPTION 'Missing RLS for review artifact'; END IF;
    FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_table_privilege(r,'public.'||t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
        THEN RAISE EXCEPTION 'Unexpected review artifact ACL'; END IF;
    END LOOP;
  END LOOP;
END
$test$;
CREATE FUNCTION pg_temp.request_correction(k uuid,actor text,candidate integer DEFAULT 5)
RETURNS void LANGUAGE sql AS $f$
 INSERT INTO public.roleplay_qa_correction_requests(request_id,session_id,candidate_id,original_qa_id,
  expected_revision,requested_by,reason,formula_version,before_dimensions,before_critical,before_total,
  after_dimensions,after_critical,after_total,payload_digest)
 VALUES(k,'session-a',candidate,1,3,actor,'Synthetic approval review','roleplay-decimal-v2',
  array_fill(960,ARRAY[5]),false,9600,array_fill(980,ARRAY[5]),false,9800,decode(repeat('00',32),'hex'))
$f$;
DO $test$
DECLARE k uuid:='00000000-0000-0000-0000-000000000020'; d bytea;
BEGIN
  BEGIN
    PERFORM pg_temp.request_correction(k,'ci-generic');
    RAISE EXCEPTION 'Generic administrator submitted request';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.request_correction(k,'ci-requester',6);
    RAISE EXCEPTION 'Wrong candidate scope accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM pg_temp.request_correction(k,'ci-requester');
  SELECT payload_digest INTO STRICT d FROM public.roleplay_qa_correction_requests WHERE request_id=k;
  IF octet_length(d)<>32 OR d=decode(repeat('00',32),'hex')
    THEN RAISE EXCEPTION 'Database did not issue digest'; END IF;
  BEGIN
    UPDATE public.roleplay_qa_correction_requests SET reason='Changed after review' WHERE request_id=k;
    RAISE EXCEPTION 'Request rewritten';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.roleplay_qa_correction_requests WHERE request_id=k;
    RAISE EXCEPTION 'Request deleted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
      VALUES(k,'ci-requester',decode(repeat('00',32),'hex'),'ci-approver');
    RAISE EXCEPTION 'Wrong digest approved';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
      VALUES(k,'ci-generic',d,'ci-approver');
    RAISE EXCEPTION 'Wrong requester approved';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
      VALUES(k,'ci-requester',d,'ci-holder');
    RAISE EXCEPTION 'Nonadmin approver accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  -- Replacing only the candidate grant (without changing the duty) must
  -- also permanently invalidate the request unless the revocation rolls back.
  BEGIN
    DELETE FROM public.roleplay_qa_candidate_permissions WHERE actor_id='ci-requester' AND candidate_id=5;
    INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-requester',5,'request');
    BEGIN
      INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
        VALUES(k,'ci-requester',d,'ci-approver');
      RAISE EXCEPTION 'Replacement candidate-only grant revived request';
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM<>'Correction approval entitlement no longer available' THEN RAISE; END IF;
    END;
    RAISE SQLSTATE 'P9001' USING MESSAGE='Rollback synthetic candidate-only revocation';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  -- Test revocation and explicit regrant inside a rolled-back subtransaction;
  -- preserve the original authorization for the positive control below.
  BEGIN
  -- Even after duty reassignment the original requester cannot approve.
  UPDATE public.roleplay_qa_actor_permissions SET duty='approve' WHERE actor_id='ci-requester';
  BEGIN
    INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
      VALUES(k,'ci-requester',d,'ci-requester');
    RAISE EXCEPTION 'Self approval after duty change accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  UPDATE public.roleplay_qa_actor_permissions SET duty='request' WHERE actor_id='ci-requester';
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-requester',5,'request');
  BEGIN
    INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
      VALUES(k,'ci-requester',d,'ci-approver');
    RAISE EXCEPTION 'Replacement requester grant revived request';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Correction approval entitlement no longer available' THEN RAISE; END IF;
  END;
  RAISE SQLSTATE 'P9001' USING MESSAGE='Rollback synthetic entitlement changes';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
    VALUES(k,'ci-requester',d,'ci-approver');
  BEGIN
    INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
      VALUES(k,'ci-requester',d,'ci-approver');
    RAISE EXCEPTION 'Duplicate approval accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_qa_correction_approvals SET approved_at=now() WHERE request_id=k;
    RAISE EXCEPTION 'Approval rewritten';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.roleplay_qa_correction_approvals WHERE request_id=k;
    RAISE EXCEPTION 'Approval deleted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF (SELECT count(*) FROM public.roleplay_qa_revisions WHERE session_id='session-a')<>3
    OR (SELECT total_score FROM public.qa_scores WHERE id=1)<>80
    THEN RAISE EXCEPTION 'Approval altered existing QA'; END IF;
END
$test$;
SQL
# The binding must refuse existing unapproved revisions rather than silently
# grandfathering them. Keep the earlier Prisma pilot fixture unchanged.
binding_schema="$root/docs/operations/staged-sql/roleplay-qa-finalization-binding.sql"
if db < "$binding_schema" > "$workdir/binding-preflight" 2>&1; then
  echo 'Binding accepted unreconciled history' >&2; exit 1
fi
grep -q 'Existing QA revisions require explicit reconciliation' "$workdir/binding-preflight"
[[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_revisions")" == 3 ]]
[[ "$(db -c "SELECT to_regprocedure('public.guard_qa_revision_approved_content()') IS NULL")" == t ]]
# Test installation from an empty revision registry INSIDE a rolled-back
# transaction, in the already identity-checked disposable CI database only.
# The previous synthetic history and freeze flags survive the final rollback.
{
  python3 - "$binding_schema" <<'PY'
import pathlib,sys
s=pathlib.Path(sys.argv[1]).read_text().splitlines()
assert s.count('BEGIN;') == 1 and s.count('ROLLBACK;') == 1
assert s[-1]=='ROLLBACK;'
i=s.index('BEGIN;')
print('\n'.join(s[:i+1]))
print('TRUNCATE public.roleplay_qa_revisions;')
print('\n'.join(s[i+1:-1]))
PY
  cat <<'SQL'
-- Use a separate unrevised synthetic session, not the truncated original.
INSERT INTO public.roleplay_qa_correction_requests(request_id,session_id,candidate_id,original_qa_id,
 expected_revision,requested_by,reason,formula_version,before_dimensions,before_critical,before_total,
 after_dimensions,after_critical,after_total,payload_digest)
VALUES('00000000-0000-0000-0000-000000000030','session-unrevised',5,4,0,'ci-requester',
 'Synthetic finalization review','roleplay-decimal-v2',
 array_fill(800,ARRAY[5]),false,8000,array_fill(900,ARRAY[5]),false,9000,decode(repeat('00',32),'hex'));

CREATE FUNCTION pg_temp.finalize_correction(k uuid,approver text,proposed integer DEFAULT 900)
RETURNS void LANGUAGE sql AS $f$
 INSERT INTO public.roleplay_qa_revisions(session_id,original_qa_id,revision,request_id,requested_by,approved_by,
 reason,formula_version,before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total)
 VALUES('session-unrevised',4,1,k,'ci-requester',approver,
 'Synthetic finalization review','roleplay-decimal-v2',
 array_fill(800,ARRAY[5]),false,8000,array_fill(proposed,ARRAY[5]),false,proposed*10)
$f$;
DO $test$
DECLARE k uuid:='00000000-0000-0000-0000-000000000030'; d bytea;
BEGIN
  SELECT payload_digest INTO STRICT d FROM public.roleplay_qa_correction_requests WHERE request_id=k;
  BEGIN
    PERFORM pg_temp.finalize_correction('00000000-0000-0000-0000-000000000031','ci-approver');
    RAISE EXCEPTION 'Unregistered request accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.finalize_correction(k,'ci-approver');
    RAISE EXCEPTION 'Unapproved request accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
    VALUES(k,'ci-requester',d,'ci-approver');
  BEGIN
    PERFORM pg_temp.finalize_correction(k,'ci-approver',950);
    RAISE EXCEPTION 'Altered approved score accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.finalize_correction(k,'ci-generic');
    RAISE EXCEPTION 'Wrong approver accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  UPDATE public.roleplay_sessions SET recruitment_candidate_id=6 WHERE id='session-unrevised';
  BEGIN
    PERFORM pg_temp.finalize_correction(k,'ci-approver');
    RAISE EXCEPTION 'Changed candidate accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  UPDATE public.roleplay_sessions SET recruitment_candidate_id=5 WHERE id='session-unrevised';
  BEGIN
  UPDATE public.rbac_users SET role='HOLDER' WHERE id='ci-approver';
  BEGIN
    PERFORM pg_temp.finalize_correction(k,'ci-approver');
    RAISE EXCEPTION 'Revoked admin role accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  UPDATE public.rbac_users SET role='ADMIN' WHERE id='ci-approver';
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-approver',5,'approve');
  DELETE FROM public.roleplay_qa_actor_permissions WHERE actor_id='ci-requester';
  BEGIN
    PERFORM pg_temp.finalize_correction(k,'ci-approver');
    RAISE EXCEPTION 'Revoked requester entitlement accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO public.roleplay_qa_actor_permissions(actor_id,duty) VALUES('ci-requester','request');
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_revisions)
    OR (SELECT roleplay_revision_frozen FROM public.qa_scores WHERE id=4)
    THEN RAISE EXCEPTION 'Rejected finalization changed QA'; END IF;
  IF EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-unrevised',5,d,'ci-approver'))
    THEN RAISE EXCEPTION 'Approval without finalization returned receipt'; END IF;
  DELETE FROM public.roleplay_qa_candidate_permissions WHERE actor_id='ci-requester' AND candidate_id=5 AND duty='request';
  BEGIN
    PERFORM pg_temp.finalize_correction(k,'ci-approver');
    RAISE EXCEPTION 'Revoked requester candidate scope accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Revision actor entitlement no longer available' THEN RAISE; END IF;
  END;
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-requester',5,'request');
  DELETE FROM public.roleplay_qa_candidate_permissions WHERE actor_id='ci-approver' AND candidate_id=5 AND duty='approve';
  BEGIN
    PERFORM pg_temp.finalize_correction(k,'ci-approver');
    RAISE EXCEPTION 'Revoked reviewer candidate scope accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Revision actor entitlement no longer available' THEN RAISE; END IF;
  END;
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_revisions)
    OR (SELECT roleplay_revision_frozen FROM public.qa_scores WHERE id=4)
    THEN RAISE EXCEPTION 'Scope failure changed QA'; END IF;
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-approver',5,'approve');
  BEGIN
    PERFORM pg_temp.finalize_correction(k,'ci-approver');
    RAISE EXCEPTION 'Replacement grants revived pending approval';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Revision actor entitlement no longer available' THEN RAISE; END IF;
  END;
  RAISE SQLSTATE 'P9001' USING MESSAGE='Rollback synthetic entitlement changes';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  PERFORM pg_temp.finalize_correction(k,'ci-approver');
  IF NOT EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-unrevised',5,d,'ci-approver') r
     WHERE r.request_id=k AND r.original_qa_id=4 AND r.revision=1 AND r.after_total=9000)
    THEN RAISE EXCEPTION 'Committed revision receipt not recovered'; END IF;
  IF EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-unrevised',6,d,'ci-approver'))
    THEN RAISE EXCEPTION 'Receipt accepted wrong candidate'; END IF;
  IF EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-a',5,d,'ci-approver'))
    THEN RAISE EXCEPTION 'Receipt accepted wrong session'; END IF;
  IF EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-unrevised',5,decode(repeat('00',32),'hex'),'ci-approver'))
    THEN RAISE EXCEPTION 'Receipt accepted wrong digest'; END IF;
  IF EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-unrevised',5,d,'ci-requester'))
    THEN RAISE EXCEPTION 'Receipt accepted requester instead of approver'; END IF;
  IF EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-unrevised',5,d,'ci-generic'))
    THEN RAISE EXCEPTION 'Receipt accepted generic administrator'; END IF;
  INSERT INTO public.roleplay_qa_actor_permissions(actor_id,duty) VALUES('ci-generic','approve');
  IF EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-unrevised',5,d,'ci-generic'))
    THEN RAISE EXCEPTION 'Receipt accepted a different entitled approver'; END IF;
  DELETE FROM public.roleplay_qa_actor_permissions WHERE actor_id='ci-generic';
  IF EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-unrevised',5,d,NULL))
    THEN RAISE EXCEPTION 'Receipt accepted absent actor'; END IF;
  UPDATE public.roleplay_qa_actor_permissions SET duty='request' WHERE actor_id='ci-approver';
  IF EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-unrevised',5,d,'ci-approver'))
    THEN RAISE EXCEPTION 'Revoked approver receipt accepted'; END IF;
  UPDATE public.roleplay_qa_actor_permissions SET duty='approve' WHERE actor_id='ci-approver';
  IF EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-unrevised',5,d,'ci-approver'))
    THEN RAISE EXCEPTION 'Receipt scope reactivated after duty restoration'; END IF;
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-approver',5,'approve');
  DELETE FROM public.roleplay_qa_candidate_permissions WHERE actor_id='ci-approver' AND candidate_id=5 AND duty='approve';
  IF EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'session-unrevised',5,d,'ci-approver'))
    THEN RAISE EXCEPTION 'Revoked candidate scope receipt accepted'; END IF;
  INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('ci-approver',5,'approve');
  IF (SELECT to_jsonb(r) FROM public.read_qa_revision_receipt(k,'session-unrevised',5,d,'ci-approver') r)
    IS DISTINCT FROM (SELECT to_jsonb(r) FROM public.read_qa_revision_receipt(k,'session-unrevised',5,d,'ci-approver') r)
    THEN RAISE EXCEPTION 'Receipt changed on retry'; END IF;
  IF has_function_privilege('anon','public.read_qa_revision_receipt(uuid,text,integer,bytea,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.read_qa_revision_receipt(uuid,text,integer,bytea,text)','EXECUTE')
    OR has_function_privilege('service_role','public.read_qa_revision_receipt(uuid,text,integer,bytea,text)','EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected receipt EXECUTE grant'; END IF;
  IF (SELECT count(*) FROM public.roleplay_qa_revisions WHERE request_id=k)<>1
    OR (SELECT after_total FROM public.roleplay_qa_revisions WHERE request_id=k) IS DISTINCT FROM 9000
    OR (SELECT roleplay_revision_frozen AND total_score=80 FROM public.qa_scores WHERE id=4) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Approved revision did not preserve original'; END IF;
  BEGIN
    PERFORM pg_temp.finalize_correction(k,'ci-approver');
    RAISE EXCEPTION 'Duplicate finalization accepted';
  EXCEPTION WHEN check_violation OR unique_violation THEN NULL; END;
END
$test$;
ROLLBACK;
SQL
} | db
[[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_revisions")" == 3 ]]
[[ "$(db -c "SELECT NOT roleplay_revision_frozen AND total_score=80 FROM public.qa_scores WHERE id=4")" == t ]]
[[ "$(db -c "SELECT to_regprocedure('public.guard_qa_revision_approved_content()') IS NULL")" == t ]]
[[ "$(db -c "SELECT to_regprocedure('public.read_qa_revision_receipt(uuid,text,integer,bytea,text)') IS NULL")" == t ]]
echo 'Isolated QA revision registry and exact snapshot SQL checks passed.'
