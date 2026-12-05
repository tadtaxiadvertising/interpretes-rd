-- DESIGN ONLY. Requires the staged revision and actor permission registries.
-- No production execution, backfill, grants or application writes authorized.
BEGIN;

CREATE TABLE public.roleplay_qa_correction_requests (
  request_id UUID PRIMARY KEY,
  session_id TEXT NOT NULL,
  candidate_id INTEGER NOT NULL CHECK(candidate_id>0),
  original_qa_id INTEGER NOT NULL,
  expected_revision INTEGER NOT NULL CHECK(expected_revision BETWEEN 0 AND 999),
  requested_by TEXT NOT NULL REFERENCES public.rbac_users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000 AND reason=btrim(reason)),
  formula_version TEXT NOT NULL CHECK(formula_version='roleplay-decimal-v2'),
  before_dimensions INTEGER[] NOT NULL,
  before_critical BOOLEAN NOT NULL,
  before_total INTEGER NOT NULL,
  after_dimensions INTEGER[] NOT NULL,
  after_critical BOOLEAN NOT NULL,
  after_total INTEGER NOT NULL,
  payload_digest BYTEA NOT NULL CHECK(octet_length(payload_digest)=32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(request_id,requested_by,payload_digest),
  FOREIGN KEY(session_id,original_qa_id) REFERENCES public.roleplay_sessions(id,qa_score_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK(public.roleplay_revision_total(before_dimensions,before_critical) IS NOT NULL
    AND before_total=public.roleplay_revision_total(before_dimensions,before_critical)),
  CHECK(public.roleplay_revision_total(after_dimensions,after_critical) IS NOT NULL
    AND after_total=public.roleplay_revision_total(after_dimensions,after_critical)),
  CHECK((before_total>=7000)=(after_total>=7000)),
  CHECK((before_dimensions,before_critical) IS DISTINCT FROM (after_dimensions,after_critical))
);

CREATE TABLE public.roleplay_qa_correction_approvals (
  request_id UUID PRIMARY KEY,
  requested_by TEXT NOT NULL,
  reviewed_digest BYTEA NOT NULL CHECK(octet_length(reviewed_digest)=32),
  approved_by TEXT NOT NULL REFERENCES public.rbac_users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(request_id,requested_by,reviewed_digest)
    REFERENCES public.roleplay_qa_correction_requests(request_id,requested_by,payload_digest)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK(requested_by<>approved_by)
);

-- This digest is a DB-issued review token, not a secret or signature.
-- The client must echo the token from the exact server-rendered request.
-- Typed values, field order and version are fixed by this staged contract;
-- do not reproduce PostgreSQL JSON text serialization in JavaScript.
CREATE FUNCTION public.guard_qa_correction_request() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'Correction request is immutable' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.roleplay_sessions s
    WHERE s.id=NEW.session_id AND s.recruitment_candidate_id=NEW.candidate_id
      AND s.qa_score_id=NEW.original_qa_id AND s.status::text='EVALUATED') THEN
    RAISE EXCEPTION 'Correction request session scope unavailable' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.rbac_users u JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=u.id
    WHERE u.id=NEW.requested_by AND u.role::text='ADMIN' AND p.duty='request'
    FOR SHARE OF u,p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction requester permission unavailable' USING ERRCODE='23514';
  END IF;
  NEW.payload_digest:=sha256(convert_to(jsonb_build_array(
    'qa-correction-request-v1',NEW.request_id,NEW.session_id,NEW.candidate_id,
    NEW.original_qa_id,NEW.expected_revision,NEW.requested_by,NEW.reason,NEW.formula_version,
    NEW.before_dimensions,NEW.before_critical,NEW.before_total,
    NEW.after_dimensions,NEW.after_critical,NEW.after_total)::text,'UTF8'));
  RETURN NEW;
END
$guard$;

CREATE FUNCTION public.guard_qa_correction_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'Correction approval is immutable' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.rbac_users u JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=u.id
    WHERE u.id=NEW.approved_by AND u.role::text='ADMIN' AND p.duty='approve'
    FOR SHARE OF u,p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction approver permission unavailable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER qa_correction_request_guard BEFORE INSERT OR UPDATE OR DELETE
  ON public.roleplay_qa_correction_requests FOR EACH ROW EXECUTE FUNCTION public.guard_qa_correction_request();
CREATE TRIGGER qa_correction_approval_guard BEFORE INSERT OR UPDATE OR DELETE
  ON public.roleplay_qa_correction_approvals FOR EACH ROW EXECUTE FUNCTION public.guard_qa_correction_approval();

ALTER TABLE public.roleplay_qa_correction_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roleplay_qa_correction_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roleplay_qa_correction_requests,public.roleplay_qa_correction_approvals FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_qa_correction_request(),public.guard_qa_correction_approval() FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.roleplay_qa_correction_requests,public.roleplay_qa_correction_approvals FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_qa_correction_request(),public.guard_qa_correction_approval() FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- These rows are review artifacts only, not executable revisions. They do not
-- authorize a write or change any effective score. No existing revision FK
-- is changed until a separate, tested atomic finalization service is ready.
ROLLBACK;
