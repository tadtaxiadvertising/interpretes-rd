-- DESIGN ONLY: disposable CI pilot, never a production migration.
BEGIN;

-- An archive marker is independent of the recruitment verdict. The latest
-- event is the administrative marker; no event means unarchived.
CREATE TABLE public.recruitment_archive_events (
  candidate_id INTEGER NOT NULL REFERENCES public.recruitment_candidates(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK(version>0),
  expected_version INTEGER NOT NULL CHECK(expected_version>=0 AND version=expected_version+1),
  request_id UUID NOT NULL UNIQUE,
  operation TEXT NOT NULL CHECK(operation IN ('archive','restore')),
  actor_id TEXT NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 256 AND actor_id=btrim(actor_id)),
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 10 AND 1000 AND reason=btrim(reason)),
  recorded_at TIMESTAMPTZ NOT NULL,
  db_session_role TEXT NOT NULL,
  db_effective_role TEXT NOT NULL,
  PRIMARY KEY(candidate_id,version)
);

CREATE FUNCTION public.guard_recruitment_archive_event() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE prior_version INTEGER; prior_operation TEXT; application_state TEXT;
BEGIN
  -- Use fresh statements after a lock wait, and reject partial visibility.
  IF current_setting('transaction_isolation')<>'read committed' OR
     pg_catalog.row_security_active('public.recruitment_archive_events'::regclass) OR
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
  PERFORM u.id FROM public.rbac_users u WHERE u.id=NEW.actor_id AND u.role::text='ADMIN' FOR SHARE OF u;
  IF NOT FOUND THEN RAISE EXCEPTION 'Archive actor unavailable' USING ERRCODE='23514'; END IF;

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

ALTER TABLE public.recruitment_archive_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.recruitment_archive_events FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_recruitment_archive_event(),public.guard_recruitment_archive_history() FROM PUBLIC;
DO $acl$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.recruitment_archive_events FROM %I',r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_recruitment_archive_event(),public.guard_recruitment_archive_history() FROM %I',r);
    END IF;
  END LOOP;
END
$acl$;
ROLLBACK;
