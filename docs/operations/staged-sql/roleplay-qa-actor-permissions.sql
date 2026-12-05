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

ALTER TABLE public.roleplay_qa_actor_permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roleplay_qa_actor_permissions FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.roleplay_qa_actor_permissions FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- Deliberately empty, no bootstrap grants and no client policies.
-- Only the disposable fixture harness may replace this final rollback.
ROLLBACK;
