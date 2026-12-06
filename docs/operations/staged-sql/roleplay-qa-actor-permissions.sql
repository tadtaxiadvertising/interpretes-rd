-- DESIGN ONLY. No permission is assigned and no production execution authorized.
BEGIN;

-- One dedicated duty per immutable Auth.js RBAC identity. This is a current
-- entitlement registry, not evidence of an actual request or approval.
-- The lifecycle and audit of grants/revocations still need an approved policy.
-- Epochs are never reused, including after transaction rollback or actor
-- entitlement deletion. No runtime role receives sequence access.
CREATE SEQUENCE public.roleplay_qa_grant_epoch_seq AS BIGINT NO CYCLE;
CREATE TABLE public.roleplay_qa_actor_permissions (
  actor_id TEXT PRIMARY KEY REFERENCES public.rbac_users(id) ON DELETE RESTRICT,
  duty TEXT NOT NULL CHECK(duty IN ('request','approve')),
  grant_epoch BIGINT NOT NULL UNIQUE CHECK(grant_epoch>0),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Separate narrow candidate entitlement. A change of duty must not transfer
-- scope to the new duty. Both this grant and the current global duty are
-- required; grants alone never confer access. No grants are bootstrapped.
CREATE TABLE public.roleplay_qa_candidate_permissions (
  actor_id TEXT NOT NULL REFERENCES public.rbac_users(id) ON DELETE RESTRICT,
  candidate_id INTEGER NOT NULL REFERENCES public.recruitment_candidates(id) ON DELETE RESTRICT,
  duty TEXT NOT NULL CHECK(duty IN ('request','approve')),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  grant_epoch BIGINT NOT NULL CHECK(grant_epoch>0),
  grant_id BIGINT NOT NULL UNIQUE CHECK(grant_id>0),
  PRIMARY KEY(actor_id,candidate_id,duty,grant_epoch)
);
CREATE INDEX roleplay_qa_candidate_permissions_candidate_idx
  ON public.roleplay_qa_candidate_permissions(candidate_id);
-- All global entitlement inserts and updates issue a fresh epoch, even
-- same-duty updates. Restoring a duty is not restoring its former scopes.
CREATE FUNCTION public.issue_qa_grant_epoch() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  IF TG_OP='UPDATE' AND NEW.actor_id IS DISTINCT FROM OLD.actor_id THEN
    RAISE EXCEPTION 'QA entitlement identity is immutable' USING ERRCODE='23514';
  END IF;
  NEW.grant_epoch:=nextval('public.roleplay_qa_grant_epoch_seq'::regclass);
  NEW.granted_at:=clock_timestamp();
  RETURN NEW;
END
$guard$;
CREATE TRIGGER qa_actor_grant_epoch BEFORE INSERT OR UPDATE ON public.roleplay_qa_actor_permissions
  FOR EACH ROW EXECUTE FUNCTION public.issue_qa_grant_epoch();

-- The candidate grant is stamped by the server using the locked current
-- entitlement. Old rows can remain for investigation but never authorize
-- access under a different epoch. Updates cannot restamp an old grant.
CREATE FUNCTION public.bind_qa_candidate_grant_epoch() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'QA candidate grant is immutable' USING ERRCODE='23514';
  END IF;
  SELECT p.grant_epoch INTO NEW.grant_epoch
    FROM public.rbac_users u JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=u.id
    WHERE u.id=NEW.actor_id AND u.role::text='ADMIN' AND p.duty=NEW.duty
      AND NOT pg_catalog.row_security_active('public.roleplay_qa_actor_permissions'::regclass)
      AND NOT pg_catalog.row_security_active('public.rbac_users'::regclass)
    FOR SHARE OF u,p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Current QA entitlement unavailable for grant' USING ERRCODE='23514';
  END IF;
  NEW.grant_id:=nextval('public.roleplay_qa_grant_epoch_seq'::regclass);
  NEW.granted_at:=clock_timestamp();
  RETURN NEW;
END
$guard$;
CREATE TRIGGER qa_candidate_grant_epoch BEFORE INSERT OR UPDATE ON public.roleplay_qa_candidate_permissions
  FOR EACH ROW EXECUTE FUNCTION public.bind_qa_candidate_grant_epoch();

-- Losing ADMIN invalidates the existing QA epoch even if the global duty
-- is retained. Role restoration does not issue candidate permissions.
CREATE FUNCTION public.invalidate_qa_epoch_on_role_loss() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  IF OLD.role::text='ADMIN' AND NEW.role::text IS DISTINCT FROM 'ADMIN' THEN
    -- A partially visible registry could silently skip invalidation. Fail
    -- the whole demotion rather than leave a scope that can reactivate.
    IF pg_catalog.row_security_active('public.roleplay_qa_actor_permissions'::regclass) THEN
      RAISE EXCEPTION 'QA epoch invalidation visibility unavailable' USING ERRCODE='23514';
    END IF;
    UPDATE public.roleplay_qa_actor_permissions SET duty=duty WHERE actor_id=OLD.id;
  END IF;
  RETURN NULL;
END
$guard$;
CREATE TRIGGER qa_actor_role_loss AFTER UPDATE ON public.rbac_users
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_qa_epoch_on_role_loss();

-- Database-level evidence of effective permission mutations. No foreign
-- keys to live grants/actors: revocation or later deletion cannot erase
-- the historical subject identifier. Database roles are NOT app actors.
CREATE TABLE public.roleplay_qa_permission_events (
  event_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope TEXT NOT NULL CHECK(scope IN ('global','candidate')),
  operation TEXT NOT NULL CHECK(operation IN ('grant','rotate','revoke')),
  actor_id TEXT NOT NULL,
  candidate_id INTEGER,
  before_duty TEXT CHECK(before_duty IN ('request','approve')),
  before_epoch BIGINT CHECK(before_epoch>0),
  after_duty TEXT CHECK(after_duty IN ('request','approve')),
  after_epoch BIGINT CHECK(after_epoch>0),
  before_grant_id BIGINT CHECK(before_grant_id>0),
  after_grant_id BIGINT CHECK(after_grant_id>0),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  db_session_role TEXT NOT NULL,
  db_effective_role TEXT NOT NULL,
  CHECK((scope='global' AND candidate_id IS NULL AND before_grant_id IS NULL AND after_grant_id IS NULL) OR
    (scope='candidate' AND candidate_id IS NOT NULL AND candidate_id>0 AND operation<>'rotate'
      AND (before_grant_id IS NOT NULL)=(before_epoch IS NOT NULL)
      AND (after_grant_id IS NOT NULL)=(after_epoch IS NOT NULL))),
  CHECK((operation='grant' AND before_duty IS NULL AND before_epoch IS NULL
      AND after_duty IS NOT NULL AND after_epoch IS NOT NULL)
    OR (operation='revoke' AND before_duty IS NOT NULL AND before_epoch IS NOT NULL
      AND after_duty IS NULL AND after_epoch IS NULL)
    OR (operation='rotate' AND before_duty IS NOT NULL AND before_epoch IS NOT NULL
      AND after_duty IS NOT NULL AND after_epoch IS NOT NULL AND after_epoch<>before_epoch))
);
CREATE INDEX roleplay_qa_permission_events_actor_idx ON public.roleplay_qa_permission_events(actor_id,event_id);

CREATE FUNCTION public.record_qa_permission_event() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE event_scope TEXT; subject TEXT; candidate INTEGER;
  old_duty TEXT; new_duty TEXT; old_epoch BIGINT; new_epoch BIGINT; event_operation TEXT;
  old_grant BIGINT; new_grant BIGINT;
BEGIN
  IF TG_TABLE_SCHEMA<>'public' OR TG_TABLE_NAME NOT IN ('roleplay_qa_actor_permissions','roleplay_qa_candidate_permissions') THEN
    RAISE EXCEPTION 'Unexpected QA permission audit source' USING ERRCODE='23514';
  END IF;
  event_scope:=CASE WHEN TG_TABLE_NAME='roleplay_qa_actor_permissions' THEN 'global' ELSE 'candidate' END;
  IF TG_OP IN ('UPDATE','DELETE') THEN
    subject:=OLD.actor_id; old_duty:=OLD.duty; old_epoch:=OLD.grant_epoch;
    IF event_scope='candidate' THEN candidate:=OLD.candidate_id; old_grant:=OLD.grant_id; END IF;
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') THEN
    subject:=NEW.actor_id; new_duty:=NEW.duty; new_epoch:=NEW.grant_epoch;
    IF event_scope='candidate' THEN candidate:=NEW.candidate_id; new_grant:=NEW.grant_id; END IF;
  END IF;
  event_operation:=CASE TG_OP WHEN 'INSERT' THEN 'grant' WHEN 'UPDATE' THEN 'rotate' WHEN 'DELETE' THEN 'revoke' END;
  INSERT INTO public.roleplay_qa_permission_events(scope,operation,actor_id,candidate_id,
    before_duty,before_epoch,after_duty,after_epoch,before_grant_id,after_grant_id,db_session_role,db_effective_role)
  VALUES(event_scope,event_operation,subject,candidate,old_duty,old_epoch,new_duty,new_epoch,old_grant,new_grant,session_user::text,current_user::text);
  RETURN NULL;
END
$guard$;
CREATE TRIGGER qa_actor_permission_event AFTER INSERT OR UPDATE OR DELETE ON public.roleplay_qa_actor_permissions
  FOR EACH ROW EXECUTE FUNCTION public.record_qa_permission_event();
CREATE TRIGGER qa_candidate_permission_event AFTER INSERT OR UPDATE OR DELETE ON public.roleplay_qa_candidate_permissions
  FOR EACH ROW EXECUTE FUNCTION public.record_qa_permission_event();

-- An append-only fence for normal DML, not protection from a superuser
-- or table owner deliberately disabling triggers/altering schema.
CREATE FUNCTION public.guard_qa_permission_event_history() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  RAISE EXCEPTION 'QA permission audit history is append-only' USING ERRCODE='23514';
END
$guard$;
CREATE TRIGGER qa_permission_event_immutable BEFORE UPDATE OR DELETE ON public.roleplay_qa_permission_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_qa_permission_event_history();
CREATE TRIGGER qa_permission_event_no_truncate BEFORE TRUNCATE ON public.roleplay_qa_permission_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_qa_permission_event_history();
-- TRUNCATE bypasses row events; require recorded row revocations instead.
CREATE TRIGGER qa_actor_permission_no_truncate BEFORE TRUNCATE ON public.roleplay_qa_actor_permissions
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_qa_permission_event_history();
CREATE TRIGGER qa_candidate_permission_no_truncate BEFORE TRUNCATE ON public.roleplay_qa_candidate_permissions
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_qa_permission_event_history();

ALTER TABLE public.roleplay_qa_permission_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roleplay_qa_candidate_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roleplay_qa_actor_permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roleplay_qa_actor_permissions,public.roleplay_qa_candidate_permissions,public.roleplay_qa_permission_events FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.roleplay_qa_grant_epoch_seq,public.roleplay_qa_permission_events_event_id_seq FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_qa_grant_epoch(),public.bind_qa_candidate_grant_epoch(),public.invalidate_qa_epoch_on_role_loss(),public.record_qa_permission_event(),public.guard_qa_permission_event_history() FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.roleplay_qa_actor_permissions,public.roleplay_qa_candidate_permissions,public.roleplay_qa_permission_events FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON SEQUENCE public.roleplay_qa_grant_epoch_seq,public.roleplay_qa_permission_events_event_id_seq FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION public.issue_qa_grant_epoch(),public.bind_qa_candidate_grant_epoch(),public.invalidate_qa_epoch_on_role_loss(),public.record_qa_permission_event(),public.guard_qa_permission_event_history() FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- Deliberately empty, no bootstrap grants and no client policies.
-- Only the disposable fixture harness may replace this final rollback.
ROLLBACK;
