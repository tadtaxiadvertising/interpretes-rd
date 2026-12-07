-- DESIGN ONLY: disposable CI pilot, never a production migration.
BEGIN;

-- Dedicated entitlements, no bootstrap or runtime grants. Separate duties
-- and exact candidate scope; an ADMIN role alone never grants either duty.
CREATE SEQUENCE public.recruitment_archive_grant_seq AS BIGINT NO CYCLE;
CREATE TABLE public.recruitment_archive_permissions (
  actor_id TEXT NOT NULL REFERENCES public.rbac_users(id) ON DELETE RESTRICT,
  candidate_id INTEGER NOT NULL REFERENCES public.recruitment_candidates(id) ON DELETE RESTRICT,
  operation TEXT NOT NULL CHECK(operation IN ('archive','restore')),
  grant_id BIGINT NOT NULL UNIQUE CHECK(grant_id>0),
  granted_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(actor_id,candidate_id,operation)
);
CREATE FUNCTION public.issue_recruitment_archive_grant() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'Archive entitlement must be revoked and reissued' USING ERRCODE='23514';
  END IF;
  IF pg_catalog.row_security_active('public.rbac_users'::regclass) THEN
    RAISE EXCEPTION 'Archive entitlement visibility unavailable' USING ERRCODE='23514';
  END IF;
  PERFORM u.id FROM public.rbac_users u WHERE u.id=NEW.actor_id AND u.role::text='ADMIN' FOR SHARE OF u;
  IF NOT FOUND THEN RAISE EXCEPTION 'Archive entitlement actor unavailable' USING ERRCODE='23514'; END IF;
  NEW.grant_id:=nextval('public.recruitment_archive_grant_seq'::regclass);
  NEW.granted_at:=clock_timestamp();
  RETURN NEW;
END
$guard$;
CREATE TRIGGER recruitment_archive_grant_guard BEFORE INSERT OR UPDATE ON public.recruitment_archive_permissions
  FOR EACH ROW EXECUTE FUNCTION public.issue_recruitment_archive_grant();

-- Historical grant identities survive revocation and removal of the
-- subject. No FK to a mutable actor, candidate or live entitlement.
CREATE TABLE public.recruitment_archive_permission_events (
  grant_id BIGINT NOT NULL CHECK(grant_id>0),
  change TEXT NOT NULL CHECK(change IN ('grant','revoke')),
  actor_id TEXT NOT NULL,
  candidate_id INTEGER NOT NULL CHECK(candidate_id>0),
  operation TEXT NOT NULL CHECK(operation IN ('archive','restore')),
  granted_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  db_session_role TEXT NOT NULL,
  db_effective_role TEXT NOT NULL,
  PRIMARY KEY(grant_id,change),
  -- The historical grant can be referenced with its exact subject and duty.
  UNIQUE(grant_id,change,actor_id,candidate_id,operation)
);
CREATE INDEX recruitment_archive_permission_history_scope_idx
  ON public.recruitment_archive_permission_events(actor_id,candidate_id,operation,grant_id);

CREATE FUNCTION public.record_recruitment_archive_permission_event() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE grant_row public.recruitment_archive_permissions%ROWTYPE; event_change TEXT;
BEGIN
  IF TG_TABLE_SCHEMA<>'public' OR TG_TABLE_NAME<>'recruitment_archive_permissions'
     OR TG_OP NOT IN ('INSERT','DELETE') THEN
    RAISE EXCEPTION 'Unexpected archive permission audit source' USING ERRCODE='23514';
  END IF;
  IF pg_catalog.row_security_active('public.recruitment_archive_permission_events'::regclass) THEN
    RAISE EXCEPTION 'Archive permission audit visibility unavailable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' THEN grant_row:=NEW; event_change:='grant';
  ELSE grant_row:=OLD; event_change:='revoke'; END IF;
  -- Audit only effective mutations, in the same transaction. A failed
  -- statement, ON CONFLICT DO NOTHING or rollback cannot record a grant.
  INSERT INTO public.recruitment_archive_permission_events
    (grant_id,change,actor_id,candidate_id,operation,granted_at,recorded_at,db_session_role,db_effective_role)
  VALUES(grant_row.grant_id,event_change,grant_row.actor_id,grant_row.candidate_id,
    grant_row.operation,grant_row.granted_at,clock_timestamp(),session_user::text,current_user::text);
  RETURN NULL;
END
$guard$;
CREATE TRIGGER recruitment_archive_permission_audit AFTER INSERT OR DELETE ON public.recruitment_archive_permissions
  FOR EACH ROW EXECUTE FUNCTION public.record_recruitment_archive_permission_event();

-- Demotion permanently removes current scopes. Restoring ADMIN does not
-- restore permissions; new grants must be issued explicitly.
CREATE FUNCTION public.revoke_archive_grants_on_role_loss() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  IF OLD.role::text='ADMIN' AND NEW.role::text IS DISTINCT FROM 'ADMIN' THEN
    IF pg_catalog.row_security_active('public.recruitment_archive_permissions'::regclass) THEN
      RAISE EXCEPTION 'Archive entitlement revocation visibility unavailable' USING ERRCODE='23514';
    END IF;
    DELETE FROM public.recruitment_archive_permissions WHERE actor_id=OLD.id;
  END IF;
  RETURN NULL;
END
$guard$;
CREATE TRIGGER recruitment_archive_role_loss AFTER UPDATE ON public.rbac_users
  FOR EACH ROW EXECUTE FUNCTION public.revoke_archive_grants_on_role_loss();

-- An archive marker is independent of the recruitment verdict. The latest
-- event is the administrative marker; no event means unarchived.
CREATE TABLE public.recruitment_archive_events (
  candidate_id INTEGER NOT NULL REFERENCES public.recruitment_candidates(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK(version>0),
  expected_version INTEGER NOT NULL CHECK(expected_version>=0 AND version=expected_version+1),
  request_id UUID NOT NULL UNIQUE,
  operation TEXT NOT NULL CHECK(operation IN ('archive','restore')),
  actor_id TEXT NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 256 AND actor_id=btrim(actor_id)),
  expected_grant_id BIGINT NOT NULL CHECK(expected_grant_id>0),
  grant_id BIGINT NOT NULL CHECK(grant_id>0 AND grant_id=expected_grant_id),
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 10 AND 1000 AND reason=btrim(reason)),
  recorded_at TIMESTAMPTZ NOT NULL,
  db_session_role TEXT NOT NULL,
  db_effective_role TEXT NOT NULL,
  grant_change TEXT GENERATED ALWAYS AS ('grant'::text) STORED,
  PRIMARY KEY(candidate_id,version),
  CONSTRAINT recruitment_archive_event_grant_evidence_fk
    FOREIGN KEY(grant_id,grant_change,actor_id,candidate_id,operation)
    REFERENCES public.recruitment_archive_permission_events(grant_id,change,actor_id,candidate_id,operation)
);

CREATE FUNCTION public.guard_recruitment_archive_event() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE prior_version INTEGER; prior_operation TEXT; application_state TEXT;
BEGIN
  -- Use fresh statements after a lock wait, and reject partial visibility.
  IF current_setting('transaction_isolation')<>'read committed' OR
     pg_catalog.row_security_active('public.recruitment_archive_events'::regclass) OR
     pg_catalog.row_security_active('public.recruitment_archive_permissions'::regclass) OR
     pg_catalog.row_security_active('public.recruitment_candidates'::regclass) OR
     pg_catalog.row_security_active('public.recruitment_applications'::regclass) OR
     pg_catalog.row_security_active('public.roleplay_sessions'::regclass) OR
     pg_catalog.row_security_active('public.rbac_users'::regclass) THEN
    RAISE EXCEPTION 'Archive evidence visibility unavailable' USING ERRCODE='23514';
  END IF;
  IF NEW.candidate_id IS NULL OR NEW.candidate_id<1 OR NEW.expected_version IS NULL OR
     NEW.expected_version<0 OR NEW.expected_version>=2147483647 THEN
    RAISE EXCEPTION 'Invalid archive scope or version' USING ERRCODE='23514';
  END IF;
  -- Same recipient key as the administrative assignment and legacy retry.
  PERFORM pg_advisory_xact_lock(hashtextextended('roleplay:candidate:'||NEW.candidate_id::text,0));
  PERFORM c.id FROM public.recruitment_candidates c WHERE c.id=NEW.candidate_id FOR UPDATE OF c;
  IF NOT FOUND THEN RAISE EXCEPTION 'Archive candidate unavailable' USING ERRCODE='23514'; END IF;

  -- Only a persisted RBAC admin is accepted in this isolated design.
  -- This is NOT authentication: a future server boundary must derive the actor
  -- from the authenticated session. No runtime grant or endpoint is provided.
  -- Lock the live actor then the exact scope, in the same order as demotion.
  PERFORM u.id FROM public.rbac_users u WHERE u.id=NEW.actor_id AND u.role::text='ADMIN' FOR SHARE OF u;
  IF NOT FOUND THEN RAISE EXCEPTION 'Archive actor unavailable' USING ERRCODE='23514'; END IF;
  SELECT p.grant_id INTO NEW.grant_id FROM public.recruitment_archive_permissions p
    WHERE p.actor_id=NEW.actor_id AND p.candidate_id=NEW.candidate_id AND p.operation=NEW.operation
    FOR SHARE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Archive operation entitlement unavailable' USING ERRCODE='23514'; END IF;
  -- The trusted preparation boundary must retain the original grant ID.
  -- A new grant must never silently authorize an old prepared request.
  IF NEW.expected_grant_id IS NULL OR NEW.expected_grant_id IS DISTINCT FROM NEW.grant_id THEN
    RAISE EXCEPTION 'Archive request entitlement changed' USING ERRCODE='23514';
  END IF;

  SELECT e.version,e.operation INTO prior_version,prior_operation
    FROM public.recruitment_archive_events e WHERE e.candidate_id=NEW.candidate_id
    ORDER BY e.version DESC LIMIT 1;
  IF NOT FOUND THEN prior_version:=0; prior_operation:='restore'; END IF;
  IF NEW.expected_version<>prior_version OR NEW.operation IS NULL OR
     NEW.operation NOT IN ('archive','restore') OR NEW.operation=prior_operation THEN
    RAISE EXCEPTION 'Archive transition or version conflict' USING ERRCODE='23514';
  END IF;
  IF NEW.operation='archive' THEN
    -- Conservative initial policy: exactly one already-closed non-hired
    -- application. No application, open applications and HIRED are excluded.
    SELECT a.status::text INTO application_state
      FROM public.recruitment_applications a WHERE a.candidate_id=NEW.candidate_id FOR SHARE OF a;
    IF NOT FOUND OR application_state IS NULL OR
       application_state NOT IN ('REJECTED','WITHDRAWN','EXPIRED') THEN
      RAISE EXCEPTION 'Archive requires a closed non-hired application' USING ERRCODE='23514';
    END IF;
    -- Lock currently linked sessions before evaluating their status.
    PERFORM s.id FROM public.roleplay_sessions s WHERE s.recruitment_candidate_id=NEW.candidate_id
      ORDER BY s.id FOR SHARE OF s;
    IF EXISTS(SELECT 1 FROM public.roleplay_sessions s WHERE s.recruitment_candidate_id=NEW.candidate_id
      AND (s.status IS NULL OR s.status::text NOT IN ('EVALUATED','PASSED','FAILED','EXPIRED','CANCELLED'))) THEN
      RAISE EXCEPTION 'Archive has active or unknown roleplay sessions' USING ERRCODE='23514';
    END IF;
  END IF;
  -- All metadata and version originate at the DB boundary.
  NEW.version:=prior_version+1;
  NEW.recorded_at:=clock_timestamp();
  NEW.db_session_role:=session_user::text;
  NEW.db_effective_role:=current_user::text;
  RETURN NEW;
END
$guard$;

CREATE TRIGGER recruitment_archive_event_guard BEFORE INSERT ON public.recruitment_archive_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_recruitment_archive_event();
CREATE FUNCTION public.guard_recruitment_archive_history() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  RAISE EXCEPTION 'Recruitment archive history is append-only' USING ERRCODE='23514';
END
$guard$;
CREATE TRIGGER recruitment_archive_immutable BEFORE UPDATE OR DELETE ON public.recruitment_archive_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_recruitment_archive_history();
CREATE TRIGGER recruitment_archive_no_truncate BEFORE TRUNCATE ON public.recruitment_archive_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_recruitment_archive_history();

-- Prepared requests are a separate experimental journal. No runtime endpoint
-- or mandatory event binding in this phase. Historical identity survives
-- revocation; retaining a proposal does not by itself authorize execution.
CREATE TABLE public.recruitment_archive_requests (
  request_id UUID PRIMARY KEY,
  candidate_id INTEGER NOT NULL CHECK(candidate_id>0),
  expected_version INTEGER NOT NULL CHECK(expected_version>=0 AND expected_version<2147483647),
  operation TEXT NOT NULL CHECK(operation IN ('archive','restore')),
  actor_id TEXT NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 256 AND actor_id=btrim(actor_id)),
  expected_grant_id BIGINT NOT NULL CHECK(expected_grant_id>0),
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 10 AND 1000 AND reason=btrim(reason)),
  prepared_at TIMESTAMPTZ NOT NULL,
  db_session_role TEXT NOT NULL,
  db_effective_role TEXT NOT NULL,
  grant_change TEXT GENERATED ALWAYS AS ('grant'::text) STORED,
  CONSTRAINT recruitment_archive_request_grant_evidence_fk
    FOREIGN KEY(expected_grant_id,grant_change,actor_id,candidate_id,operation)
    REFERENCES public.recruitment_archive_permission_events(grant_id,change,actor_id,candidate_id,operation)
);
CREATE FUNCTION public.guard_recruitment_archive_request() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE prior_version INTEGER; prior_operation TEXT;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR
     pg_catalog.row_security_active('public.recruitment_archive_requests'::regclass) OR
     pg_catalog.row_security_active('public.recruitment_archive_events'::regclass) OR
     pg_catalog.row_security_active('public.recruitment_archive_permissions'::regclass) OR
     pg_catalog.row_security_active('public.recruitment_candidates'::regclass) OR
     pg_catalog.row_security_active('public.rbac_users'::regclass) THEN
    RAISE EXCEPTION 'Archive preparation visibility unavailable' USING ERRCODE='23514';
  END IF;
  IF NEW.candidate_id IS NULL OR NEW.candidate_id<1 OR NEW.expected_version IS NULL OR
     NEW.expected_version<0 OR NEW.expected_version>=2147483647 OR
     NEW.operation IS NULL OR NEW.operation NOT IN ('archive','restore') THEN
    RAISE EXCEPTION 'Invalid archive preparation scope' USING ERRCODE='23514';
  END IF;
  -- Same lock ordering as execution; capture a fresh version and live grant.
  PERFORM pg_advisory_xact_lock(hashtextextended('roleplay:candidate:'||NEW.candidate_id::text,0));
  PERFORM c.id FROM public.recruitment_candidates c WHERE c.id=NEW.candidate_id FOR UPDATE OF c;
  IF NOT FOUND THEN RAISE EXCEPTION 'Archive preparation candidate unavailable' USING ERRCODE='23514'; END IF;
  PERFORM u.id FROM public.rbac_users u WHERE u.id=NEW.actor_id AND u.role::text='ADMIN' FOR SHARE OF u;
  IF NOT FOUND THEN RAISE EXCEPTION 'Archive preparation actor unavailable' USING ERRCODE='23514'; END IF;
  SELECT p.grant_id INTO NEW.expected_grant_id FROM public.recruitment_archive_permissions p
    WHERE p.actor_id=NEW.actor_id AND p.candidate_id=NEW.candidate_id AND p.operation=NEW.operation
    FOR SHARE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Archive preparation entitlement unavailable' USING ERRCODE='23514'; END IF;
  SELECT e.version,e.operation INTO prior_version,prior_operation
    FROM public.recruitment_archive_events e WHERE e.candidate_id=NEW.candidate_id
    ORDER BY e.version DESC LIMIT 1;
  IF NOT FOUND THEN prior_version:=0; prior_operation:='restore'; END IF;
  IF NEW.expected_version<>prior_version OR NEW.operation=prior_operation THEN
    RAISE EXCEPTION 'Archive preparation transition or version conflict' USING ERRCODE='23514';
  END IF;
  NEW.prepared_at:=clock_timestamp();
  NEW.db_session_role:=session_user::text;
  NEW.db_effective_role:=current_user::text;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER recruitment_archive_request_guard BEFORE INSERT ON public.recruitment_archive_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_recruitment_archive_request();
CREATE TRIGGER recruitment_archive_request_immutable BEFORE UPDATE OR DELETE ON public.recruitment_archive_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_recruitment_archive_history();
CREATE TRIGGER recruitment_archive_request_no_truncate BEFORE TRUNCATE ON public.recruitment_archive_requests
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_recruitment_archive_history();
ALTER TABLE public.recruitment_archive_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.recruitment_archive_requests FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_recruitment_archive_request() FROM PUBLIC;

CREATE TRIGGER recruitment_archive_permission_events_immutable BEFORE UPDATE OR DELETE ON public.recruitment_archive_permission_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_recruitment_archive_history();
CREATE TRIGGER recruitment_archive_permission_events_no_truncate BEFORE TRUNCATE ON public.recruitment_archive_permission_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_recruitment_archive_history();
ALTER TABLE public.recruitment_archive_permission_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.recruitment_archive_permission_events FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_recruitment_archive_permission_event() FROM PUBLIC;

CREATE TRIGGER recruitment_archive_permissions_no_truncate BEFORE TRUNCATE ON public.recruitment_archive_permissions
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_recruitment_archive_history();
ALTER TABLE public.recruitment_archive_permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.recruitment_archive_permissions FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.recruitment_archive_grant_seq FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_recruitment_archive_grant(),public.revoke_archive_grants_on_role_loss() FROM PUBLIC;
ALTER TABLE public.recruitment_archive_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.recruitment_archive_events FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_recruitment_archive_event(),public.guard_recruitment_archive_history() FROM PUBLIC;
DO $acl$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.recruitment_archive_events,public.recruitment_archive_permissions,public.recruitment_archive_permission_events,public.recruitment_archive_requests FROM %I',r);
      EXECUTE format('REVOKE ALL ON SEQUENCE public.recruitment_archive_grant_seq FROM %I',r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.issue_recruitment_archive_grant(),public.revoke_archive_grants_on_role_loss(),public.record_recruitment_archive_permission_event() FROM %I',r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_recruitment_archive_event(),public.guard_recruitment_archive_history(),public.guard_recruitment_archive_request() FROM %I',r);
    END IF;
  END LOOP;
END
$acl$;

-- State/ownership write fence, still DESIGN ONLY. The parent row is the
-- serialization point: archive/restore take FOR UPDATE and cooperating or
-- non-cooperating child INSERTs take FOR KEY SHARE before reading the journal.
-- Existing-row UPDATEs already hold a child lock; use NOWAIT on the parent
-- to avoid waiting in reverse order against the archive transaction.
CREATE FUNCTION public.guard_recruitment_archived_child_write() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE old_candidate INTEGER; new_candidate INTEGER; scope_id INTEGER; latest_operation TEXT; parent_found BOOLEAN;
BEGIN
  IF TG_TABLE_SCHEMA<>'public' OR TG_TABLE_NAME NOT IN ('roleplay_sessions','recruitment_applications')
     OR TG_OP NOT IN ('INSERT','UPDATE','DELETE') THEN
    RAISE EXCEPTION 'Unexpected archive writer guard source' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='roleplay_sessions' THEN
    IF TG_OP<>'DELETE' THEN new_candidate:=NEW.recruitment_candidate_id; END IF;
    IF TG_OP<>'INSERT' THEN old_candidate:=OLD.recruitment_candidate_id; END IF;
  ELSE
    IF TG_OP<>'DELETE' THEN new_candidate:=NEW.candidate_id; END IF;
    IF TG_OP<>'INSERT' THEN old_candidate:=OLD.candidate_id; END IF;
  END IF;
  IF old_candidate IS NULL AND new_candidate IS NULL THEN
    IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  IF TG_OP='UPDATE' AND old_candidate IS NOT DISTINCT FROM new_candidate
     AND OLD.status IS NOT DISTINCT FROM NEW.status THEN RETURN NEW; END IF;

  -- REPEATABLE READ could retain a pre-archive snapshot even after waiting
  -- on the unchanged parent row. Fail closed rather than infer freshness.
  IF current_setting('transaction_isolation')<>'read committed' OR
     pg_catalog.row_security_active('public.recruitment_candidates'::regclass) OR
     pg_catalog.row_security_active('public.recruitment_archive_events'::regclass) THEN
    RAISE EXCEPTION 'Archive writer visibility unavailable' USING ERRCODE='23514';
  END IF;
  FOR scope_id IN SELECT DISTINCT scope FROM unnest(ARRAY[old_candidate,new_candidate]) AS ids(scope)
    WHERE scope IS NOT NULL ORDER BY scope
  LOOP
    IF scope_id<1 THEN RAISE EXCEPTION 'Invalid archive writer candidate' USING ERRCODE='23514'; END IF;
    IF TG_OP='INSERT' THEN
      PERFORM c.id FROM public.recruitment_candidates c WHERE c.id=scope_id FOR KEY SHARE OF c;
    ELSE
      PERFORM c.id FROM public.recruitment_candidates c WHERE c.id=scope_id FOR KEY SHARE OF c NOWAIT;
    END IF;
    parent_found:=FOUND;
    -- Separate volatile statement, fresh READ COMMITTED snapshot after lock.
    SELECT e.operation INTO latest_operation FROM public.recruitment_archive_events e
      WHERE e.candidate_id=scope_id ORDER BY e.version DESC LIMIT 1;
    IF FOUND AND latest_operation='archive' THEN
      IF TG_OP='DELETE' THEN
        RAISE EXCEPTION 'Archived candidate forbids historical child deletion' USING ERRCODE='23514';
      END IF;
      RAISE EXCEPTION 'Archived candidate forbids state or ownership write' USING ERRCODE='23514';
    END IF;
    IF NOT parent_found THEN
      -- Preserve ordinary FK CASCADE / SET NULL when the parent has already
      -- been deleted by this transaction. A validated RESTRICT journal FK
      -- means a removed parent cannot have ANY archive history.
      IF latest_operation IS NOT NULL OR scope_id IS DISTINCT FROM old_candidate OR
         NOT (TG_OP='DELETE' OR (TG_OP='UPDATE' AND TG_TABLE_NAME='roleplay_sessions' AND new_candidate IS NULL)) THEN
        RAISE EXCEPTION 'Archive writer candidate unavailable' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER recruitment_archive_roleplay_write_guard
  BEFORE INSERT OR DELETE OR UPDATE OF recruitment_candidate_id,status ON public.roleplay_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_recruitment_archived_child_write();
CREATE TRIGGER recruitment_archive_application_write_guard
  BEFORE INSERT OR DELETE OR UPDATE OF candidate_id,status ON public.recruitment_applications
  FOR EACH ROW EXECUTE FUNCTION public.guard_recruitment_archived_child_write();
-- TRUNCATE skips row triggers. Do not permit it as ordinary maintenance
-- while this staged retention contract is installed, even with no markers.
CREATE TRIGGER recruitment_archive_roleplay_no_truncate BEFORE TRUNCATE ON public.roleplay_sessions
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_recruitment_archive_history();
CREATE TRIGGER recruitment_archive_application_no_truncate BEFORE TRUNCATE ON public.recruitment_applications
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_recruitment_archive_history();
REVOKE ALL ON FUNCTION public.guard_recruitment_archived_child_write() FROM PUBLIC;
DO $writer_acl$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_recruitment_archived_child_write() FROM %I',r);
    END IF;
  END LOOP;
END
$writer_acl$;

ROLLBACK;
