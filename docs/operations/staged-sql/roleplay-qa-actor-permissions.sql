-- DESIGN ONLY. No permission is assigned and no production execution authorized.
BEGIN;

-- One dedicated duty per immutable Auth.js RBAC identity. This is a current
-- entitlement registry, not evidence of an actual request or approval.
-- The lifecycle and audit of grants/revocations still need an approved policy.
CREATE TABLE public.roleplay_qa_actor_permissions (
  actor_id TEXT PRIMARY KEY REFERENCES public.rbac_users(id) ON DELETE RESTRICT,
  duty TEXT NOT NULL CHECK(duty IN ('request','approve')),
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
  PRIMARY KEY(actor_id,candidate_id,duty)
);
CREATE INDEX roleplay_qa_candidate_permissions_candidate_idx
  ON public.roleplay_qa_candidate_permissions(candidate_id);
ALTER TABLE public.roleplay_qa_candidate_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roleplay_qa_actor_permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roleplay_qa_actor_permissions,public.roleplay_qa_candidate_permissions FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.roleplay_qa_actor_permissions,public.roleplay_qa_candidate_permissions FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- Deliberately empty, no bootstrap grants and no client policies.
-- Only the disposable fixture harness may replace this final rollback.
ROLLBACK;
