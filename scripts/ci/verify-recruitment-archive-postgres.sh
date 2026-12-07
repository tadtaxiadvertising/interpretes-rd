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
CREATE TABLE public.recruitment_applications(candidate_id integer PRIMARY KEY REFERENCES public.recruitment_candidates(id) ON DELETE CASCADE,status text NOT NULL);
CREATE TABLE public.roleplay_sessions(id text PRIMARY KEY,recruitment_candidate_id integer REFERENCES public.recruitment_candidates(id) ON DELETE SET NULL,status text NOT NULL);
INSERT INTO public.recruitment_candidates VALUES(1,80),(2,NULL),(3,NULL),(4,NULL),(5,NULL),(6,NULL);
INSERT INTO public.rbac_users VALUES('ci-admin','ADMIN'),('ci-holder','HOLDER'),('ci-ungranted','ADMIN'),('ci-archive-only','ADMIN');
INSERT INTO public.recruitment_applications VALUES(1,'REJECTED'),(2,'APPLIED'),(3,'HIRED'),(4,'WITHDRAWN'),(6,'EXPIRED');
INSERT INTO public.roleplay_sessions VALUES('historic',1,'EVALUATED'),('active',4,'STARTED'),('unknown',6,'UNKNOWN');
SQL
schema="$root/docs/operations/staged-sql/recruitment-archive-events.sql"
db < "$schema"
[[ "$(db -c "SELECT to_regclass('public.recruitment_archive_events') IS NULL AND to_regclass('public.recruitment_archive_requests') IS NULL")" == t ]]
{
python3 - "$schema" <<'PY'
import pathlib,sys
s=pathlib.Path(sys.argv[1]).read_text().rstrip()
assert s.splitlines().count('BEGIN;')==1
assert s.splitlines().count('ROLLBACK;')==1 and s.endswith('ROLLBACK;')
print(s[:-len('ROLLBACK;')])
PY
cat <<'SQL'
INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation)
SELECT 'ci-admin',c.id,o.operation FROM public.recruitment_candidates c CROSS JOIN (VALUES('archive'),('restore')) o(operation);
INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation) VALUES('ci-archive-only',1,'archive');
CREATE FUNCTION pg_temp.record_archive(c integer,v integer,op text,actor text DEFAULT 'ci-admin',k uuid DEFAULT gen_random_uuid(),why text DEFAULT 'Synthetic archive reason',prepared_grant bigint DEFAULT NULL)
RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.recruitment_archive_events(candidate_id,expected_version,version,request_id,operation,actor_id,expected_grant_id,grant_id,reason,recorded_at,db_session_role,db_effective_role)
  VALUES(c,v,999,k,op,actor,COALESCE(prepared_grant,(SELECT p.grant_id FROM public.recruitment_archive_permissions p WHERE p.actor_id=actor AND p.candidate_id=c AND p.operation=op)),999999,why,'2000-01-01T00:00:00Z','forged','forged')
$f$;
DO $test$
DECLARE r text; c integer; k uuid:=gen_random_uuid(); audit_before bigint; old_grant bigint; new_grant bigint; constraint_hit text; prepared_id uuid:=gen_random_uuid();
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.recruitment_archive_events'::regclass) THEN RAISE EXCEPTION 'Missing RLS'; END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.recruitment_archive_permission_events'::regclass)
    THEN RAISE EXCEPTION 'Missing archive audit RLS'; END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.recruitment_archive_requests'::regclass) THEN RAISE EXCEPTION 'Missing request RLS'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(r,'public.recruitment_archive_events','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_function_privilege(r,'public.guard_recruitment_archive_event()','EXECUTE')
      OR has_function_privilege(r,'public.guard_recruitment_archive_history()','EXECUTE')
      OR has_function_privilege(r,'public.guard_recruitment_archived_child_write()','EXECUTE')
      OR has_table_privilege(r,'public.recruitment_archive_permissions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_sequence_privilege(r,'public.recruitment_archive_grant_seq','USAGE,SELECT,UPDATE')
      OR has_function_privilege(r,'public.issue_recruitment_archive_grant()','EXECUTE')
      OR has_function_privilege(r,'public.revoke_archive_grants_on_role_loss()','EXECUTE')
      OR has_table_privilege(r,'public.recruitment_archive_permission_events','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_function_privilege(r,'public.record_recruitment_archive_permission_event()','EXECUTE')
      OR has_table_privilege(r,'public.recruitment_archive_requests','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_function_privilege(r,'public.guard_recruitment_archive_request()','EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected archive ACL'; END IF;
  END LOOP;
  -- Test the independent preparation journal without creating archive events.
  BEGIN
    INSERT INTO public.recruitment_archive_requests(request_id,candidate_id,expected_version,operation,actor_id,expected_grant_id,reason,prepared_at,db_session_role,db_effective_role)
      VALUES(prepared_id,1,0,'archive','ci-archive-only',999999,'Synthetic prepared request','2000-01-01','forged','forged') RETURNING expected_grant_id INTO old_grant;
    IF NOT EXISTS(SELECT 1 FROM public.recruitment_archive_requests q JOIN public.recruitment_archive_permissions p
      ON p.grant_id=q.expected_grant_id AND p.actor_id=q.actor_id AND p.candidate_id=q.candidate_id AND p.operation=q.operation
      WHERE q.request_id=prepared_id AND q.expected_grant_id<>999999 AND q.prepared_at>'2000-01-01'
        AND q.db_session_role=session_user::text AND q.db_effective_role=current_user::text) THEN
      RAISE EXCEPTION 'Prepared metadata or entitlement mismatch';
    END IF;
    BEGIN
      INSERT INTO public.recruitment_archive_requests(request_id,candidate_id,expected_version,operation,actor_id,reason)
        VALUES(prepared_id,1,0,'archive','ci-archive-only','Synthetic duplicate request');
      RAISE EXCEPTION 'Duplicate prepared UUID accepted';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
      UPDATE public.recruitment_archive_requests SET reason='Synthetic rewritten reason';
      RAISE EXCEPTION 'Prepared request rewritten';
    EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Recruitment archive history is append-only' THEN RAISE; END IF; END;
    BEGIN
      DELETE FROM public.recruitment_archive_requests;
      RAISE EXCEPTION 'Prepared request deleted';
    EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Recruitment archive history is append-only' THEN RAISE; END IF; END;
    BEGIN
      TRUNCATE public.recruitment_archive_requests;
      RAISE EXCEPTION 'Prepared request truncated';
    EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Recruitment archive history is append-only' THEN RAISE; END IF; END;
    DELETE FROM public.recruitment_archive_permissions WHERE actor_id='ci-archive-only';
    INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation)
      VALUES('ci-archive-only',1,'archive') RETURNING grant_id INTO new_grant;
    IF new_grant=old_grant OR NOT EXISTS(SELECT 1 FROM public.recruitment_archive_requests WHERE request_id=prepared_id AND expected_grant_id=old_grant) THEN
      RAISE EXCEPTION 'Prepared request changed after grant reissue';
    END IF;
    RAISE SQLSTATE 'P9001' USING MESSAGE='rollback preparation fixture';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  IF EXISTS(SELECT 1 FROM public.recruitment_archive_requests) OR EXISTS(SELECT 1 FROM public.recruitment_archive_events) THEN
    RAISE EXCEPTION 'Preparation fixture leaked rows';
  END IF;
  BEGIN
    INSERT INTO public.recruitment_archive_requests(request_id,candidate_id,expected_version,operation,actor_id,reason)
      VALUES(gen_random_uuid(),1,0,'archive','ci-ungranted','Synthetic ungranted request');
    RAISE EXCEPTION 'Ungrantable preparation accepted';
  EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Archive preparation entitlement unavailable' THEN RAISE; END IF; END;
  BEGIN
    INSERT INTO public.recruitment_archive_requests(request_id,candidate_id,expected_version,operation,actor_id,reason)
      VALUES(gen_random_uuid(),1,0,'archive','ci-holder','Synthetic nonadmin request');
    RAISE EXCEPTION 'Nonadmin preparation accepted';
  EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Archive preparation actor unavailable' THEN RAISE; END IF; END;
  BEGIN
    INSERT INTO public.recruitment_archive_requests(request_id,candidate_id,expected_version,operation,actor_id,reason)
      VALUES(gen_random_uuid(),1,1,'archive','ci-admin','Synthetic stale version');
    RAISE EXCEPTION 'Stale preparation accepted';
  EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Archive preparation transition or version conflict' THEN RAISE; END IF; END;
  -- Verify effective grants, no-op INSERTs, rollback and immutable history.
  SELECT count(*) INTO audit_before FROM public.recruitment_archive_permission_events;
  IF audit_before<>13 OR EXISTS(
    SELECT 1 FROM public.recruitment_archive_permissions p
    WHERE NOT EXISTS(SELECT 1 FROM public.recruitment_archive_permission_events e
      WHERE e.grant_id=p.grant_id AND e.change='grant' AND e.actor_id=p.actor_id
        AND e.candidate_id=p.candidate_id AND e.operation=p.operation AND e.granted_at=p.granted_at
        AND e.db_session_role=session_user::text AND e.db_effective_role=current_user::text)
  ) THEN RAISE EXCEPTION 'Initial grant audit mismatch'; END IF;
  INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation)
    VALUES('ci-archive-only',1,'archive') ON CONFLICT DO NOTHING;
  IF (SELECT count(*) FROM public.recruitment_archive_permission_events)<>audit_before THEN
    RAISE EXCEPTION 'No-op grant recorded';
  END IF;
  BEGIN
    INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation)
      VALUES('ci-ungranted',1,'archive');
    RAISE SQLSTATE 'P9001' USING MESSAGE='rollback synthetic grant';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  BEGIN
    DELETE FROM public.recruitment_archive_permissions WHERE actor_id='ci-archive-only';
    RAISE SQLSTATE 'P9001' USING MESSAGE='rollback synthetic revocation';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  IF (SELECT count(*) FROM public.recruitment_archive_permission_events)<>audit_before OR
    NOT EXISTS(SELECT 1 FROM public.recruitment_archive_permissions WHERE actor_id='ci-archive-only')
    THEN RAISE EXCEPTION 'Rolled-back entitlement audit persisted'; END IF;
  SELECT grant_id INTO old_grant FROM public.recruitment_archive_permissions WHERE actor_id='ci-archive-only';
  DELETE FROM public.recruitment_archive_permissions WHERE actor_id='ci-archive-only';
  INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation)
    VALUES('ci-archive-only',1,'archive') RETURNING grant_id INTO new_grant;
  IF new_grant<=old_grant OR (SELECT count(*) FROM public.recruitment_archive_permission_events)<>audit_before+2 OR
    NOT EXISTS(SELECT 1 FROM public.recruitment_archive_permission_events g
      JOIN public.recruitment_archive_permission_events r USING(grant_id,actor_id,candidate_id,operation,granted_at)
      WHERE g.grant_id=old_grant AND g.change='grant' AND r.change='revoke') OR
    NOT EXISTS(SELECT 1 FROM public.recruitment_archive_permission_events WHERE grant_id=new_grant AND change='grant')
    THEN RAISE EXCEPTION 'Reissued grant audit mismatch'; END IF;
  -- Previously prepared requests cannot borrow a later grant of the same scope.
  BEGIN
    PERFORM pg_temp.record_archive(1,0,'archive','ci-archive-only',gen_random_uuid(),'Synthetic stale archive',old_grant);
    RAISE EXCEPTION 'Old archive grant accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Archive request entitlement changed' THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO public.recruitment_archive_events(candidate_id,expected_version,request_id,operation,actor_id,reason)
      VALUES(1,0,gen_random_uuid(),'archive','ci-archive-only','Synthetic missing grant');
    RAISE EXCEPTION 'Missing expected grant accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Archive request entitlement changed' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM pg_temp.record_archive(1,0,'archive','ci-archive-only',gen_random_uuid(),'Synthetic fresh archive',new_grant);
    IF NOT EXISTS(SELECT 1 FROM public.recruitment_archive_events WHERE candidate_id=1 AND expected_grant_id=new_grant AND grant_id=new_grant) THEN
      RAISE EXCEPTION 'Fresh archive grant binding missing';
    END IF;
    SELECT grant_id INTO old_grant FROM public.recruitment_archive_permissions WHERE actor_id='ci-admin' AND candidate_id=1 AND operation='restore';
    DELETE FROM public.recruitment_archive_permissions WHERE actor_id='ci-admin' AND candidate_id=1 AND operation='restore';
    INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation) VALUES('ci-admin',1,'restore') RETURNING grant_id INTO new_grant;
    BEGIN
      PERFORM pg_temp.record_archive(1,1,'restore','ci-admin',gen_random_uuid(),'Synthetic stale restore',old_grant);
      RAISE EXCEPTION 'Old restore grant accepted';
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM<>'Archive request entitlement changed' THEN RAISE; END IF;
    END;
    PERFORM pg_temp.record_archive(1,1,'restore','ci-admin',gen_random_uuid(),'Synthetic fresh restore',new_grant);
    IF NOT EXISTS(SELECT 1 FROM public.recruitment_archive_events WHERE candidate_id=1 AND version=2 AND expected_grant_id=new_grant AND grant_id=new_grant) THEN
      RAISE EXCEPTION 'Fresh restore grant binding missing';
    END IF;
    RAISE SQLSTATE 'P9001' USING MESSAGE='rollback synthetic grant binding';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  IF EXISTS(SELECT 1 FROM public.recruitment_archive_events) OR
     (SELECT count(*) FROM public.recruitment_archive_permission_events)<>audit_before+2 THEN
    RAISE EXCEPTION 'Grant binding fixture leaked evidence';
  END IF;
  BEGIN
    UPDATE public.recruitment_archive_permission_events SET actor_id='forged';
    RAISE EXCEPTION 'Permission audit rewritten';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.recruitment_archive_permission_events;
    RAISE EXCEPTION 'Permission audit deleted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  -- PostgreSQL checks incoming FKs before invoking BEFORE TRUNCATE.
  -- Test both the native restriction and the trigger when all referencing
  -- tables are included (an explicit attempt to bypass the native check).
  BEGIN
    TRUNCATE public.recruitment_archive_permission_events;
    RAISE EXCEPTION 'Permission audit truncated';
  EXCEPTION WHEN feature_not_supported THEN
    IF SQLERRM<>'cannot truncate a table referenced in a foreign key constraint' THEN RAISE; END IF;
  END;
  BEGIN
    TRUNCATE public.recruitment_archive_permission_events,public.recruitment_archive_events,public.recruitment_archive_requests;
    RAISE EXCEPTION 'Permission audit and archive truncated together';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Recruitment archive history is append-only' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.recruitment_archive_permission_events)<>audit_before+2 THEN
    RAISE EXCEPTION 'Permission history changed after rejected truncation';
  END IF;
  -- Fault injection: a privileged fixture suppresses the audit trigger.
  -- Even a valid live grant must not produce an archive without exact evidence.
  -- Roll back the trigger change and all synthetic rows together.
  BEGIN
    ALTER TABLE public.recruitment_archive_permissions DISABLE TRIGGER recruitment_archive_permission_audit;
    INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation)
      VALUES('ci-ungranted',1,'archive') RETURNING grant_id INTO new_grant;
    BEGIN
      PERFORM pg_temp.record_archive(1,0,'archive','ci-ungranted');
      RAISE EXCEPTION 'Archive accepted missing grant evidence';
    EXCEPTION WHEN foreign_key_violation THEN
      GET STACKED DIAGNOSTICS constraint_hit=CONSTRAINT_NAME;
      IF constraint_hit IS DISTINCT FROM 'recruitment_archive_event_grant_evidence_fk' THEN RAISE; END IF;
    END;
    INSERT INTO public.recruitment_archive_permission_events
      (grant_id,change,actor_id,candidate_id,operation,granted_at,recorded_at,db_session_role,db_effective_role)
      SELECT grant_id,'grant',actor_id,candidate_id,'restore',granted_at,clock_timestamp(),session_user::text,current_user::text
      FROM public.recruitment_archive_permissions WHERE grant_id=new_grant;
    BEGIN
      PERFORM pg_temp.record_archive(1,0,'archive','ci-ungranted');
      RAISE EXCEPTION 'Archive accepted mismatched historical duty';
    EXCEPTION WHEN foreign_key_violation THEN
      GET STACKED DIAGNOSTICS constraint_hit=CONSTRAINT_NAME;
      IF constraint_hit IS DISTINCT FROM 'recruitment_archive_event_grant_evidence_fk' THEN RAISE; END IF;
    END;
    RAISE SQLSTATE 'P9001' USING MESSAGE='rollback synthetic evidence faults';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  IF EXISTS(SELECT 1 FROM public.recruitment_archive_permissions WHERE actor_id='ci-ungranted') OR
     EXISTS(SELECT 1 FROM public.recruitment_archive_permission_events WHERE actor_id='ci-ungranted') OR
     EXISTS(SELECT 1 FROM public.recruitment_archive_events WHERE actor_id='ci-ungranted') OR
     NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.recruitment_archive_permissions'::regclass
       AND tgname='recruitment_archive_permission_audit' AND tgenabled='O') THEN
    RAISE EXCEPTION 'Evidence fault fixture leaked state';
  END IF;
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

  -- Admin alone, a foreign candidate and the wrong duty must be denied.
  BEGIN
    PERFORM pg_temp.record_archive(1,0,'archive','ci-ungranted');
    RAISE EXCEPTION 'Admin without grant accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Archive operation entitlement unavailable' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM pg_temp.record_archive(2,0,'archive','ci-archive-only');
    RAISE EXCEPTION 'Foreign candidate grant accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Archive operation entitlement unavailable' THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation) VALUES('ci-holder',1,'archive');
    RAISE EXCEPTION 'Non-admin grant accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.recruitment_archive_permissions SET operation='restore' WHERE actor_id='ci-archive-only';
    RAISE EXCEPTION 'Mutable grant accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    TRUNCATE public.recruitment_archive_permissions;
    RAISE EXCEPTION 'Grant truncate accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;

  PERFORM pg_temp.record_archive(1,0,'archive','ci-admin',k);
  IF (SELECT e.grant_id=p.grant_id FROM public.recruitment_archive_events e
      JOIN public.recruitment_archive_permissions p ON p.actor_id=e.actor_id AND p.candidate_id=e.candidate_id AND p.operation=e.operation
      WHERE e.request_id=k) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Wrong historical grant stamped'; END IF;
  BEGIN
    PERFORM pg_temp.record_archive(1,1,'restore','ci-archive-only');
    RAISE EXCEPTION 'Archive-only grant restored candidate';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Archive operation entitlement unavailable' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.rbac_users SET role='HOLDER' WHERE id='ci-admin';
    IF (SELECT count(*) FROM public.recruitment_archive_permission_events WHERE actor_id='ci-admin' AND change='revoke')<>12
      THEN RAISE EXCEPTION 'Demotion revocation audit incomplete'; END IF;
    IF EXISTS(SELECT 1 FROM public.recruitment_archive_permissions WHERE actor_id='ci-admin') THEN
      RAISE EXCEPTION 'Demotion retained grants';
    END IF;
    UPDATE public.rbac_users SET role='ADMIN' WHERE id='ci-admin';
    BEGIN
      PERFORM pg_temp.record_archive(1,1,'restore');
      RAISE EXCEPTION 'Restored role revived grant';
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM<>'Archive operation entitlement unavailable' THEN RAISE; END IF;
    END;
    INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation,grant_id,granted_at)
      VALUES('ci-admin',1,'restore',999999,'2000-01-01');
    IF (SELECT grant_id<>999999 AND granted_at>'2000-01-01' FROM public.recruitment_archive_permissions
       WHERE actor_id='ci-admin' AND candidate_id=1 AND operation='restore') IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Forged grant metadata accepted';
    END IF;
    PERFORM pg_temp.record_archive(1,1,'restore');
    RAISE SQLSTATE 'P9001' USING MESSAGE='rollback grant fixture';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  IF EXISTS(SELECT 1 FROM public.recruitment_archive_permission_events WHERE actor_id='ci-admin' AND change='revoke')
    THEN RAISE EXCEPTION 'Rolled-back demotion audit persisted'; END IF;
  -- Ordinary state/ownership writes cannot bypass an archived marker.
  BEGIN
    INSERT INTO public.roleplay_sessions VALUES('blocked-new',1,'DRAFT');
    RAISE EXCEPTION 'New archived session accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_sessions SET status='STARTED' WHERE id='historic';
    RAISE EXCEPTION 'Archived session reopened';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_sessions SET recruitment_candidate_id=NULL WHERE id='historic';
    RAISE EXCEPTION 'Archived ownership detached';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.roleplay_sessions SET recruitment_candidate_id=1 WHERE id='active';
    RAISE EXCEPTION 'Reassignment to archived candidate accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.recruitment_applications SET status='APPLIED' WHERE candidate_id=1;
    RAISE EXCEPTION 'Archived application reopened';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.recruitment_applications SET candidate_id=5 WHERE candidate_id=1;
    RAISE EXCEPTION 'Archived application ownership changed';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.roleplay_sessions WHERE id='historic';
    RAISE EXCEPTION 'Archived historical session deleted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.recruitment_applications WHERE candidate_id=1;
    RAISE EXCEPTION 'Archived application deleted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    TRUNCATE public.roleplay_sessions;
    RAISE EXCEPTION 'Session truncate accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    TRUNCATE public.recruitment_applications;
    RAISE EXCEPTION 'Application truncate accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  -- Check ordinary parent-delete FK compatibility with a candidate that
  -- has never been archived. The application cascades and the session detaches.
  INSERT INTO public.recruitment_candidates VALUES(7,NULL);
  INSERT INTO public.recruitment_applications VALUES(7,'APPLIED');
  INSERT INTO public.roleplay_sessions VALUES('cascade-compatible',7,'DRAFT');
  DELETE FROM public.recruitment_candidates WHERE id=7;
  IF EXISTS(SELECT 1 FROM public.recruitment_applications WHERE candidate_id=7) OR
    (SELECT recruitment_candidate_id IS NULL FROM public.roleplay_sessions WHERE id='cascade-compatible') IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Ordinary FK cascade compatibility lost'; END IF;
  DELETE FROM public.roleplay_sessions WHERE id='cascade-compatible';
  -- A no-op state update and a non-candidate session remain compatible.
  UPDATE public.roleplay_sessions SET status=status WHERE id='historic';
  INSERT INTO public.roleplay_sessions VALUES('interpreter-only',NULL,'STARTED');
  DELETE FROM public.roleplay_sessions WHERE id='interpreter-only';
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
    -- Restore first, then remove children to isolate the journal's
    -- independent RESTRICT FK. The whole subtransaction rolls back.
    PERFORM pg_temp.record_archive(1,1,'restore');
    DELETE FROM public.recruitment_archive_permissions WHERE candidate_id=1;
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
[[ "$(db -c "SELECT to_regclass('public.recruitment_archive_events') IS NULL AND to_regclass('public.recruitment_archive_requests') IS NULL")" == t ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_candidates")" == 6 ]]
echo 'Isolated archive journal, transitions, immutability and evidence checks passed.'


# Phase 2: install both rollback-only designs in one disposable transaction.
# Keep the legacy 22-race fixture below intact until every writer is adapted.
binding="$root/docs/operations/staged-sql/recruitment-archive-request-binding.sql"
{
python3 - "$schema" "$binding" <<'PY'
import pathlib,sys
print('BEGIN;')
for path in sys.argv[1:]:
    s=pathlib.Path(path).read_text().splitlines()
    assert s.count('BEGIN;')==1 and s.count('ROLLBACK;')==1
    assert s[-1]=='ROLLBACK;'
    print('\n'.join(line for line in s if line not in ('BEGIN;','ROLLBACK;')))
PY
cat <<'SQL'
INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation)
VALUES('ci-admin',1,'archive'),('ci-admin',1,'restore'),('ci-archive-only',1,'archive');
DO $binding_test$
DECLARE q uuid:=gen_random_uuid(); q2 uuid:=gen_random_uuid(); restored uuid:=gen_random_uuid();
  fresh uuid:=gen_random_uuid(); original_grant bigint; current_grant bigint; alternate_grant bigint; restore_grant bigint; r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_function_privilege(r,'public.guard_recruitment_archive_prepared_binding()','EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected prepared binding ACL';
    END IF;
  END LOOP;
  INSERT INTO public.recruitment_archive_requests(request_id,candidate_id,expected_version,operation,actor_id,reason)
    VALUES(q,1,0,'archive','ci-admin','Synthetic prepared reason') RETURNING expected_grant_id INTO original_grant;
  SELECT grant_id INTO alternate_grant FROM public.recruitment_archive_permissions
    WHERE actor_id='ci-archive-only' AND candidate_id=1 AND operation='archive';
  BEGIN
    INSERT INTO public.recruitment_archive_events(request_id,candidate_id,expected_version,operation,actor_id,expected_grant_id,reason)
      VALUES(gen_random_uuid(),1,0,'archive','ci-admin',original_grant,'Synthetic prepared reason');
    RAISE EXCEPTION 'Unprepared event accepted';
  EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Prepared archive request unavailable' THEN RAISE; END IF; END;
  BEGIN
    INSERT INTO public.recruitment_archive_events(request_id,candidate_id,expected_version,operation,actor_id,expected_grant_id,reason)
      VALUES(q,1,0,'archive','ci-admin',original_grant,'Synthetic substituted reason');
    RAISE EXCEPTION 'Substituted reason accepted';
  EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Archive event differs from prepared request' THEN RAISE; END IF; END;
  BEGIN
    INSERT INTO public.recruitment_archive_events(request_id,candidate_id,expected_version,operation,actor_id,expected_grant_id,reason)
      VALUES(q,1,0,'archive','ci-archive-only',alternate_grant,'Synthetic prepared reason');
    RAISE EXCEPTION 'Substituted actor accepted';
  EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Archive event differs from prepared request' THEN RAISE; END IF; END;
  DELETE FROM public.recruitment_archive_permissions WHERE actor_id='ci-admin' AND candidate_id=1 AND operation='archive';
  INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation)
    VALUES('ci-admin',1,'archive') RETURNING grant_id INTO current_grant;
  BEGIN
    INSERT INTO public.recruitment_archive_events(request_id,candidate_id,expected_version,operation,actor_id,expected_grant_id,reason)
      VALUES(q,1,0,'archive','ci-admin',current_grant,'Synthetic prepared reason');
    RAISE EXCEPTION 'Substituted new grant accepted';
  EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Archive event differs from prepared request' THEN RAISE; END IF; END;
  IF EXISTS(SELECT 1 FROM public.recruitment_archive_events) THEN RAISE EXCEPTION 'Rejected event persisted'; END IF;
  INSERT INTO public.recruitment_archive_requests(request_id,candidate_id,expected_version,operation,actor_id,reason)
    VALUES(q2,1,0,'archive','ci-admin','Synthetic fresh request') RETURNING expected_grant_id INTO current_grant;
  BEGIN
    INSERT INTO public.recruitment_archive_events(request_id,candidate_id,expected_version,operation,actor_id,expected_grant_id,reason)
      VALUES(q2,1,0,'archive','ci-admin',current_grant,'Synthetic fresh request');
    RAISE SQLSTATE 'P9001' USING MESSAGE='rollback bound event';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  IF EXISTS(SELECT 1 FROM public.recruitment_archive_events) OR NOT EXISTS(SELECT 1 FROM public.recruitment_archive_requests WHERE request_id=q2) THEN
    RAISE EXCEPTION 'Bound event rollback consumed request';
  END IF;
  INSERT INTO public.recruitment_archive_events(request_id,candidate_id,expected_version,operation,actor_id,expected_grant_id,reason)
    VALUES(q2,1,0,'archive','ci-admin',current_grant,'Synthetic fresh request');
  INSERT INTO public.recruitment_archive_requests(request_id,candidate_id,expected_version,operation,actor_id,reason)
    VALUES(restored,1,1,'restore','ci-admin','Synthetic restore request') RETURNING expected_grant_id INTO restore_grant;
  INSERT INTO public.recruitment_archive_events(request_id,candidate_id,expected_version,operation,actor_id,expected_grant_id,reason)
    VALUES(restored,1,1,'restore','ci-admin',restore_grant,'Synthetic restore request');
  BEGIN
    INSERT INTO public.recruitment_archive_events(request_id,candidate_id,expected_version,operation,actor_id,expected_grant_id,reason)
      VALUES(q2,1,2,'archive','ci-admin',current_grant,'Synthetic fresh request');
    RAISE EXCEPTION 'Consumed request reused with new version';
  EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Archive event differs from prepared request' THEN RAISE; END IF; END;
  INSERT INTO public.recruitment_archive_requests(request_id,candidate_id,expected_version,operation,actor_id,reason)
    VALUES(fresh,1,2,'archive','ci-admin','Synthetic second archive') RETURNING expected_grant_id INTO current_grant;
  INSERT INTO public.recruitment_archive_events(request_id,candidate_id,expected_version,operation,actor_id,expected_grant_id,reason)
    VALUES(fresh,1,2,'archive','ci-admin',current_grant,'Synthetic second archive');
  IF (SELECT count(*) FROM public.recruitment_archive_events)<>3 OR EXISTS(
    SELECT 1 FROM public.recruitment_archive_events e JOIN public.recruitment_archive_requests qrow USING(request_id)
    WHERE ROW(e.candidate_id,e.expected_version,e.operation,e.actor_id,e.expected_grant_id,e.reason)
      IS DISTINCT FROM ROW(qrow.candidate_id,qrow.expected_version,qrow.operation,qrow.actor_id,qrow.expected_grant_id,qrow.reason)
  ) THEN RAISE EXCEPTION 'Bound event chain mismatch'; END IF;
END
$binding_test$;
ROLLBACK;
SQL
} | db
[[ "$(db -c "SELECT to_regclass('public.recruitment_archive_events') IS NULL AND to_regclass('public.recruitment_archive_requests') IS NULL")" == t ]]
echo 'Isolated prepared request binding checks passed.'

# Commit both designs only inside the dedicated disposable database.
# Every multi-connection event below must use an already committed request.
python3 - "$schema" "$binding" <<'PY' | db
import pathlib,sys
print('BEGIN;')
for path in sys.argv[1:]:
    s=pathlib.Path(path).read_text().splitlines()
    assert s.count('BEGIN;')==1 and s.count('ROLLBACK;')==1
    assert s[-1]=='ROLLBACK;'
    print('\n'.join(line for line in s if line not in ('BEGIN;','ROLLBACK;')))
print('COMMIT;')
PY
db <<'SQL'
INSERT INTO public.recruitment_candidates SELECT n,80 FROM generate_series(11,34) n;
INSERT INTO public.recruitment_applications SELECT n,'REJECTED' FROM generate_series(11,34) n;
INSERT INTO public.roleplay_sessions VALUES('race-existing',17,'EVALUATED'),('race-reassign-source',25,'EVALUATED'),('race-delete-first',26,'EVALUATED'),('race-delete-rollback',27,'EVALUATED'),('race-archive-delete',28,'EVALUATED');
INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation)
SELECT 'ci-admin',c.id,o.operation FROM public.recruitment_candidates c CROSS JOIN (VALUES('archive'),('restore')) o(operation);
INSERT INTO public.rbac_users VALUES('ci-race-demotion','ADMIN');
INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation) VALUES('ci-race-demotion',34,'archive');
SQL
record_sql() {
  local prepared actor="${4:-ci-admin}"
  # Only synthetic fixture values. Preparation commits before either contender
  # starts; execution uses exactly the persisted payload, never the live grant.
  [[ "$1" =~ ^[1-9][0-9]*$ && "$2" =~ ^[0-9]+$ && "$3" =~ ^(archive|restore)$ && "$actor" =~ ^(ci-admin|ci-race-demotion)$ ]] || return 1
  prepared="$(db -c "INSERT INTO public.recruitment_archive_requests(request_id,candidate_id,expected_version,operation,actor_id,reason) VALUES(gen_random_uuid(),$1,$2,'$3','$actor','Synthetic concurrent archive reason') RETURNING request_id")" || return 1
  [[ "$prepared" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || return 1
  printf "INSERT INTO public.recruitment_archive_events(candidate_id,expected_version,request_id,operation,actor_id,expected_grant_id,reason) SELECT candidate_id,expected_version,request_id,operation,actor_id,expected_grant_id,reason FROM public.recruitment_archive_requests WHERE request_id='%s'::uuid" "$prepared"
}
db -c "$(record_sql 12 0 archive)"
db -c "$(record_sql 14 0 archive)"
db -c "$(record_sql 20 0 archive)"
db -c "$(record_sql 21 0 archive)"
workdir="$(mktemp -d)"
controller=''; writer=''; contender=''
cleanup() {
  exec 9>&- || true
  for pid in "$controller" "$writer" "$contender"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  done
  rm -rf "$workdir"
}
trap cleanup EXIT
wait_blocked() {
  local blocked="$1" blocker="$2"
  for _ in $(seq 1 100); do
    if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity a JOIN pg_stat_activity b ON b.pid=ANY(pg_blocking_pids(a.pid)) WHERE a.datname=current_database() AND b.datname=current_database() AND a.application_name='$blocked' AND b.application_name='$blocker')")" == t ]]; then return 0; fi
    sleep .05
  done
  echo "Expected lock wait not observed: $blocked / $blocker" >&2
  return 1
}
# Run two transactions with the first suspended after its mutation and
# prove the second waits for it. No fixed sleep is used as a race assertion.
race() {
  local cid="$1" win_sql="$2" lose_sql="$3" finish="$4" expected="$5" message="$6" before="$7" after="$8"
  [[ -n "$win_sql" && -n "$lose_sql" ]] || { echo 'Missing prepared race statement' >&2; return 1; }
  local gate=$((71000+cid)) fifo="$workdir/gate-$cid"
  mkfifo "$fifo"
  db >"$workdir/controller" 2>&1 <"$fifo" &
  controller=$!
  exec 9>"$fifo"
  printf "SET application_name='archive-controller'; SET statement_timeout='30s'; SELECT pg_advisory_lock(%s);\n" "$gate" >&9
  local ready=false
  for _ in $(seq 1 100); do
    if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid WHERE a.datname=current_database() AND a.application_name='archive-controller' AND l.locktype='advisory' AND l.granted AND l.objid=$gate)")" == t ]]; then ready=true; break; fi
    sleep .05
  done
  [[ "$ready" == true ]]
  db -v VERBOSITY=verbose >"$workdir/winner" 2>&1 <<SQL &
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL application_name='archive-winner';
SET LOCAL statement_timeout='25s';
$win_sql;
SELECT pg_advisory_xact_lock($gate);
$finish;
SQL
  writer=$!
  wait_blocked archive-winner archive-controller
  [[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_events WHERE candidate_id=$cid")" == "$before" ]]
  db -v VERBOSITY=verbose >"$workdir/contender" 2>&1 <<SQL &
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL application_name='archive-contender';
SET LOCAL statement_timeout='25s';
$lose_sql;
COMMIT;
SQL
  contender=$!
  if [[ "$expected" == nowait ]]; then
    if wait "$contender"; then contender=''; echo 'Expected NOWAIT conflict' >&2; exit 1; fi
    contender=''
    grep -Fq '55P03' "$workdir/contender"
  else
    wait_blocked archive-contender archive-winner
  fi
  printf "SELECT pg_advisory_unlock(%s);\n\\q\n" "$gate" >&9
  exec 9>&-
  wait "$controller"; controller=''
  wait "$writer"; writer=''
  if [[ "$expected" == nowait ]]; then
    : # contender already verified before releasing the winner
  elif [[ "$expected" == success ]]; then
    wait "$contender"; contender=''
  else
    if wait "$contender"; then
      contender=''
      echo "Unexpected concurrent success for fixture $cid" >&2; exit 1
    fi
    contender=''
    grep -Fq '23514' "$workdir/contender"
    grep -Fq "$message" "$workdir/contender"
  fi
  [[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_events WHERE candidate_id=$cid")" == "$after" ]]
}
race 11 "$(record_sql 11 0 archive)" "$(record_sql 11 0 archive)" COMMIT conflict 'Archive transition or version conflict' 0 1
race 12 "$(record_sql 12 1 restore)" "$(record_sql 12 1 restore)" COMMIT conflict 'Archive transition or version conflict' 1 2
race 13 "$(record_sql 13 0 archive)" "$(record_sql 13 0 archive)" ROLLBACK success '' 0 1
race 14 "$(record_sql 14 1 restore)" "$(record_sql 14 1 restore)" ROLLBACK success '' 1 2
# A session writer bypasses the recipient advisory key but takes the FK lock.
race 15 "INSERT INTO public.roleplay_sessions VALUES('race-insert-first',15,'STARTED')" "$(record_sql 15 0 archive)" COMMIT conflict 'Archive has active or unknown roleplay sessions' 0 0
race 16 "INSERT INTO public.roleplay_sessions VALUES('race-insert-rollback',16,'STARTED')" "$(record_sql 16 0 archive)" ROLLBACK success '' 0 1
# Existing row mutation must also be reread after the share lock.
race 17 "UPDATE public.roleplay_sessions SET status='STARTED' WHERE id='race-existing'" "$(record_sql 17 0 archive)" COMMIT conflict 'Archive has active or unknown roleplay sessions' 0 0
# Both orders are now protected, including a writer that omits the
# application advisory lock. Restoration changes the marker, not the verdict.
race 18 "$(record_sql 18 0 archive)" "INSERT INTO public.roleplay_sessions VALUES('race-archive-first',18,'STARTED')" COMMIT conflict 'Archived candidate forbids state or ownership write' 0 1
race 19 "$(record_sql 19 0 archive)" "INSERT INTO public.roleplay_sessions VALUES('race-archive-rollback',19,'STARTED')" ROLLBACK success '' 0 0
race 20 "$(record_sql 20 1 restore)" "INSERT INTO public.roleplay_sessions VALUES('race-restore-first',20,'DRAFT')" COMMIT success '' 1 2
race 21 "$(record_sql 21 1 restore)" "INSERT INTO public.roleplay_sessions VALUES('race-restore-rollback',21,'DRAFT')" ROLLBACK conflict 'Archived candidate forbids state or ownership write' 1 1
race 23 "UPDATE public.recruitment_applications SET status='APPLIED' WHERE candidate_id=23" "$(record_sql 23 0 archive)" COMMIT conflict 'Archive requires a closed non-hired application' 0 0
# A cross-candidate reassignment already holds the child row. The archived
# destination lock must fail immediately rather than introduce a lock cycle.
race 24 "$(record_sql 24 0 archive)" "UPDATE public.roleplay_sessions SET recruitment_candidate_id=24 WHERE id='race-reassign-source'" COMMIT nowait '' 0 1
# Deletion first: archive must wait for the candidate lock and re-read.
race 26 "DELETE FROM public.roleplay_sessions WHERE id='race-delete-first'" "$(record_sql 26 0 archive)" COMMIT success '' 0 1
race 27 "DELETE FROM public.roleplay_sessions WHERE id='race-delete-rollback'" "$(record_sql 27 0 archive)" ROLLBACK success '' 0 1
# Archive first: the archive holds a SHARE lock on the existing session.
# DELETE waits on that row before its trigger can run and must re-read the marker.
race 28 "$(record_sql 28 0 archive)" "DELETE FROM public.roleplay_sessions WHERE id='race-archive-delete'" COMMIT conflict 'Archived candidate forbids historical child deletion' 0 1
race 29 "DELETE FROM public.recruitment_applications WHERE candidate_id=29" "$(record_sql 29 0 archive)" COMMIT conflict 'Archive requires a closed non-hired application' 0 0
race 30 "DELETE FROM public.recruitment_applications WHERE candidate_id=30" "$(record_sql 30 0 archive)" ROLLBACK success '' 0 1
# Permission rows and live role are locked until the event commits.
race 31 "$(record_sql 31 0 archive)" "DELETE FROM public.recruitment_archive_permissions WHERE actor_id='ci-admin' AND candidate_id=31 AND operation='archive'" COMMIT success '' 0 1
race 32 "DELETE FROM public.recruitment_archive_permissions WHERE actor_id='ci-admin' AND candidate_id=32 AND operation='archive'" "$(record_sql 32 0 archive)" COMMIT conflict 'Archive operation entitlement unavailable' 0 0
race 33 "DELETE FROM public.recruitment_archive_permissions WHERE actor_id='ci-admin' AND candidate_id=33 AND operation='archive'" "$(record_sql 33 0 archive)" ROLLBACK success '' 0 1
race 34 "UPDATE public.rbac_users SET role='HOLDER' WHERE id='ci-race-demotion'" "$(record_sql 34 0 archive ci-race-demotion)" COMMIT conflict 'Archive actor unavailable' 0 0
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_permissions WHERE actor_id='ci-admin' AND candidate_id IN(31,32) AND operation='archive'")" == 0 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_events WHERE candidate_id=31 AND grant_id>0")" == 1 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_permissions WHERE actor_id='ci-race-demotion'")" == 0 ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions WHERE id='race-delete-first'")" == 0 ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions WHERE id IN('race-delete-rollback','race-archive-delete') AND status='EVALUATED'")" == 2 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_applications WHERE candidate_id=29")" == 0 ]]
[[ "$(db -c "SELECT string_agg(candidate_id::text||':'||version::text||':'||operation,',' ORDER BY candidate_id,version) FROM public.recruitment_archive_events")" == '11:1:archive,12:1:archive,12:2:restore,13:1:archive,14:1:archive,14:2:restore,16:1:archive,18:1:archive,20:1:archive,20:2:restore,21:1:archive,24:1:archive,26:1:archive,27:1:archive,28:1:archive,30:1:archive,31:1:archive,33:1:archive' ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_candidates WHERE id BETWEEN 11 AND 34 AND result_roleplay=80")" == 24 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_applications WHERE candidate_id BETWEEN 11 AND 34 AND status='REJECTED'")" == 22 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_applications WHERE candidate_id=23 AND status='APPLIED'")" == 1 ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions WHERE id IN('race-archive-first','race-insert-rollback','race-restore-rollback')")" == 0 ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions WHERE (id='race-archive-rollback' AND recruitment_candidate_id=19 AND status='STARTED') OR (id='race-restore-first' AND recruitment_candidate_id=20 AND status='DRAFT') OR (id='race-reassign-source' AND recruitment_candidate_id=25 AND status='EVALUATED')")" == 3 ]]
# A stronger isolation level cannot reuse an old journal snapshot.
if db -v VERBOSITY=verbose >"$workdir/repeatable-read" 2>&1 <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ;
INSERT INTO public.roleplay_sessions VALUES('race-repeatable-read',22,'STARTED');
COMMIT;
SQL
then echo 'Stale-snapshot writer accepted' >&2; exit 1; fi
grep -Fq '23514' "$workdir/repeatable-read"
grep -Fq 'Archive writer visibility unavailable' "$workdir/repeatable-read"
[[ "$(db -c "SELECT count(*) FROM public.roleplay_sessions WHERE id='race-repeatable-read'")" == 0 ]]
# The committed race evidence must agree with the actual permission state.
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_permission_events WHERE change='grant'")" == 61 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_permission_events WHERE change='revoke'")" == 3 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_permission_events WHERE actor_id='ci-admin' AND candidate_id IN(31,32) AND operation='archive' AND change='revoke'")" == 2 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_permission_events WHERE actor_id='ci-admin' AND candidate_id=33 AND operation='archive' AND change='revoke'")" == 0 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_permission_events WHERE actor_id='ci-race-demotion' AND candidate_id=34 AND operation='archive' AND change='revoke'")" == 1 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_events e WHERE NOT EXISTS(SELECT 1 FROM public.recruitment_archive_permission_events g WHERE g.grant_id=e.grant_id AND g.change='grant' AND g.actor_id=e.actor_id AND g.candidate_id=e.candidate_id AND g.operation=e.operation)")" == 0 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_events WHERE expected_grant_id IS DISTINCT FROM grant_id")" == 0 ]]
# All original race events must match committed requests. The original 22
# races use 4 initial requests plus 26 contender/winner requests.
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_requests")" == 30 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_events e LEFT JOIN public.recruitment_archive_requests q USING(request_id) WHERE q.request_id IS NULL OR ROW(e.candidate_id,e.expected_version,e.operation,e.actor_id,e.expected_grant_id,e.reason) IS DISTINCT FROM ROW(q.candidate_id,q.expected_version,q.operation,q.actor_id,q.expected_grant_id,q.reason)")" == 0 ]]
# Same-request replay, with the exact same UUID and payload, not merely a
# competing request for the same version. A committed event consumes it;
# a rolled-back event leaves the request available for the other connection.
db <<'SQL'
INSERT INTO public.recruitment_candidates VALUES(35,80),(36,80);
INSERT INTO public.recruitment_applications VALUES(35,'REJECTED'),(36,'REJECTED');
INSERT INTO public.recruitment_archive_permissions(actor_id,candidate_id,operation)
VALUES('ci-admin',35,'archive'),('ci-admin',36,'archive');
SQL
same_commit="$(record_sql 35 0 archive)"
same_rollback="$(record_sql 36 0 archive)"
race 35 "$same_commit" "$same_commit" COMMIT conflict 'Archive transition or version conflict' 0 1
race 36 "$same_rollback" "$same_rollback" ROLLBACK success '' 0 1
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_requests WHERE candidate_id IN(35,36)")" == 2 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_events e JOIN public.recruitment_archive_requests q USING(request_id) WHERE e.candidate_id IN(35,36) AND e.candidate_id=q.candidate_id AND e.expected_version=q.expected_version AND e.expected_grant_id=q.expected_grant_id AND e.reason=q.reason")" == 2 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_events")" == 20 ]]
[[ "$(db -c "SELECT count(*) FROM public.recruitment_archive_requests")" == 32 ]]
echo 'Isolated bound archive concurrency, same-request replay, writer fence and entitlement audit checks passed.'
