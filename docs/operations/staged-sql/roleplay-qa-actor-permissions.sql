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

ALTER TABLE public.roleplay_qa_candidate_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roleplay_qa_actor_permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roleplay_qa_actor_permissions,public.roleplay_qa_candidate_permissions FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.roleplay_qa_grant_epoch_seq FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_qa_grant_epoch(),public.bind_qa_candidate_grant_epoch(),public.invalidate_qa_epoch_on_role_loss() FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.roleplay_qa_actor_permissions,public.roleplay_qa_candidate_permissions FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON SEQUENCE public.roleplay_qa_grant_epoch_seq FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION public.issue_qa_grant_epoch(),public.bind_qa_candidate_grant_epoch(),public.invalidate_qa_epoch_on_role_loss() FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- Deliberately empty, no bootstrap grants and no client policies.
-- Only the disposable fixture harness may replace this final rollback.
ROLLBACK;
