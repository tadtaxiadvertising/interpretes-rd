-- DESIGN ONLY. Requires the staged revision and actor permission registries.
-- No production execution, backfill, grants or application writes authorized.
BEGIN;

-- Provisional 24-hour window, measured by the database clock.
-- No client-controlled lifetime or extension of an existing request.
CREATE FUNCTION public.qa_correction_request_lifetime() RETURNS INTERVAL
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $ttl$
  SELECT INTERVAL '24 hours'
$ttl$;

CREATE TABLE public.roleplay_qa_correction_requests (
  request_id UUID PRIMARY KEY,
  session_id TEXT NOT NULL,
  candidate_id INTEGER NOT NULL CHECK(candidate_id>0),
  original_qa_id INTEGER NOT NULL,
  expected_revision INTEGER NOT NULL CHECK(expected_revision BETWEEN 0 AND 999),
  requested_by TEXT NOT NULL REFERENCES public.rbac_users(id) ON DELETE RESTRICT,
  requester_grant_id BIGINT NOT NULL CHECK(requester_grant_id>0),
  reason TEXT NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000 AND reason=btrim(reason)),
  formula_version TEXT NOT NULL CHECK(formula_version='roleplay-decimal-v2'),
  before_dimensions INTEGER[] NOT NULL,
  before_critical BOOLEAN NOT NULL,
  before_total INTEGER NOT NULL,
  after_dimensions INTEGER[] NOT NULL,
  after_critical BOOLEAN NOT NULL,
  after_total INTEGER NOT NULL,
  payload_digest BYTEA NOT NULL CHECK(octet_length(payload_digest)=32),
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL CHECK(isfinite(expires_at)),
  CHECK(isfinite(created_at) AND expires_at>created_at),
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
  approver_grant_id BIGINT NOT NULL CHECK(approver_grant_id>0),
  approved_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(request_id,requested_by,reviewed_digest)
    REFERENCES public.roleplay_qa_correction_requests(request_id,requested_by,payload_digest)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK(requested_by<>approved_by)
);

-- Internal serialization row, separate from immutable request content.
-- State transitions are made only by the staged event triggers. No runtime
-- direct UPDATE grant is provisioned. Row-version changes also fence stale
-- repeatable-read transactions; a lock alone would not be sufficient.
CREATE TABLE public.roleplay_qa_correction_lifecycle (
  request_id UUID PRIMARY KEY REFERENCES public.roleplay_qa_correction_requests(request_id) ON DELETE RESTRICT,
  state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','cancelled','rejected','finalized'))
);

CREATE TABLE public.roleplay_qa_correction_cancellations (
  request_id UUID PRIMARY KEY,
  requested_by TEXT NOT NULL,
  reviewed_digest BYTEA NOT NULL CHECK(octet_length(reviewed_digest)=32),
  reason TEXT NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000 AND reason=btrim(reason)),
  cancelled_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(request_id,requested_by,reviewed_digest)
    REFERENCES public.roleplay_qa_correction_requests(request_id,requested_by,payload_digest)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE FUNCTION public.initialize_qa_correction_lifecycle() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  INSERT INTO public.roleplay_qa_correction_lifecycle(request_id) VALUES(NEW.request_id);
  RETURN NULL;
END
$guard$;
CREATE TRIGGER qa_correction_lifecycle_init AFTER INSERT ON public.roleplay_qa_correction_requests
  FOR EACH ROW EXECUTE FUNCTION public.initialize_qa_correction_lifecycle();

CREATE FUNCTION public.guard_qa_correction_cancellation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE current_state TEXT;
  scope_candidate INTEGER;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'Correction cancellation is immutable' USING ERRCODE='23514';
  END IF;
  -- Session first, then lifecycle, then the live requester entitlement.
  SELECT r.candidate_id INTO scope_candidate FROM public.roleplay_sessions s JOIN public.roleplay_qa_correction_requests r ON r.session_id=s.id
    WHERE r.request_id=NEW.request_id AND r.requested_by=NEW.requested_by
      AND r.payload_digest=NEW.reviewed_digest AND r.candidate_id=s.recruitment_candidate_id
      AND r.original_qa_id=s.qa_score_id
    FOR UPDATE OF s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cancellation request scope unavailable' USING ERRCODE='23514';
  END IF;
  SELECT state INTO current_state FROM public.roleplay_qa_correction_lifecycle
    WHERE request_id=NEW.request_id FOR UPDATE;
  IF NOT FOUND OR current_state IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'Correction request is no longer open' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.rbac_users u JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=u.id
    JOIN public.roleplay_qa_candidate_permissions g ON g.actor_id=u.id AND g.duty=p.duty AND g.grant_epoch=p.grant_epoch
    WHERE u.id=NEW.requested_by AND u.role::text='ADMIN' AND p.duty='request'
      AND g.candidate_id=scope_candidate
      AND NOT pg_catalog.row_security_active('public.roleplay_qa_candidate_permissions'::regclass)
    FOR SHARE OF u,p,g;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cancellation requester permission unavailable' USING ERRCODE='23514';
  END IF;
  NEW.cancelled_at:=clock_timestamp();
  RETURN NEW;
END
$guard$;
CREATE TRIGGER qa_correction_cancellation_guard BEFORE INSERT OR UPDATE OR DELETE
  ON public.roleplay_qa_correction_cancellations FOR EACH ROW EXECUTE FUNCTION public.guard_qa_correction_cancellation();

CREATE FUNCTION public.mark_qa_correction_cancelled() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  UPDATE public.roleplay_qa_correction_lifecycle SET state='cancelled'
    WHERE request_id=NEW.request_id AND state='open';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction cancellation transition unavailable' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END
$guard$;
CREATE TRIGGER qa_correction_cancellation_mark AFTER INSERT ON public.roleplay_qa_correction_cancellations
  FOR EACH ROW EXECUTE FUNCTION public.mark_qa_correction_cancelled();

-- Rejection is an independent review decision, not an edit or deletion.
-- Policy: an entitled independent reviewer may reject only an unapproved,
-- unexpired request. Approved requests use withdrawal by the requester.
CREATE TABLE public.roleplay_qa_correction_rejections (
  request_id UUID PRIMARY KEY,
  requested_by TEXT NOT NULL,
  reviewed_digest BYTEA NOT NULL CHECK(octet_length(reviewed_digest)=32),
  rejected_by TEXT NOT NULL REFERENCES public.rbac_users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000 AND reason=btrim(reason)),
  rejected_at TIMESTAMPTZ NOT NULL,
  FOREIGN KEY(request_id,requested_by,reviewed_digest)
    REFERENCES public.roleplay_qa_correction_requests(request_id,requested_by,payload_digest)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK(requested_by<>rejected_by)
);

CREATE FUNCTION public.guard_qa_correction_rejection() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE deadline TIMESTAMPTZ;
  scope_candidate INTEGER;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'Correction rejection is immutable' USING ERRCODE='23514';
  END IF;
  SELECT r.expires_at,r.candidate_id INTO deadline,scope_candidate FROM public.roleplay_sessions s
    JOIN public.roleplay_qa_correction_requests r ON r.session_id=s.id
    WHERE r.request_id=NEW.request_id AND r.requested_by=NEW.requested_by
      AND r.payload_digest=NEW.reviewed_digest AND r.candidate_id=s.recruitment_candidate_id
      AND r.original_qa_id=s.qa_score_id AND s.status::text='EVALUATED'
    FOR UPDATE OF s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rejection request scope unavailable' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.roleplay_qa_correction_lifecycle
    WHERE request_id=NEW.request_id AND state='open' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction request is no longer open' USING ERRCODE='23514';
  END IF;
  -- The approval trigger also locks the lifecycle row and versions it
  -- after successful insertion, fencing stale repeatable-read snapshots.
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_correction_approvals WHERE request_id=NEW.request_id) THEN
    RAISE EXCEPTION 'Approved request cannot be rejected' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.rbac_users u JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=u.id
    JOIN public.roleplay_qa_candidate_permissions g ON g.actor_id=u.id AND g.duty=p.duty AND g.grant_epoch=p.grant_epoch
    WHERE u.id=NEW.rejected_by AND u.role::text='ADMIN' AND p.duty='approve'
      AND g.candidate_id=scope_candidate
      AND NOT pg_catalog.row_security_active('public.roleplay_qa_candidate_permissions'::regclass)
    FOR SHARE OF u,p,g;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction reviewer permission unavailable' USING ERRCODE='23514';
  END IF;
  NEW.rejected_at:=clock_timestamp();
  IF deadline<=NEW.rejected_at THEN
    RAISE EXCEPTION 'Correction request expired' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER qa_correction_rejection_guard BEFORE INSERT OR UPDATE OR DELETE
  ON public.roleplay_qa_correction_rejections FOR EACH ROW EXECUTE FUNCTION public.guard_qa_correction_rejection();

CREATE FUNCTION public.mark_qa_correction_rejected() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  UPDATE public.roleplay_qa_correction_lifecycle SET state='rejected'
    WHERE request_id=NEW.request_id AND state='open';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction rejection transition unavailable' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END
$guard$;
CREATE TRIGGER qa_correction_rejection_mark AFTER INSERT ON public.roleplay_qa_correction_rejections
  FOR EACH ROW EXECUTE FUNCTION public.mark_qa_correction_rejected();

-- An approval does not close the lifecycle, but must change the row version.
-- Otherwise a transaction using an older snapshot could miss that approval.
CREATE FUNCTION public.version_qa_correction_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  UPDATE public.roleplay_qa_correction_lifecycle SET state='open'
    WHERE request_id=NEW.request_id AND state='open';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction approval transition unavailable' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END
$guard$;
CREATE TRIGGER qa_correction_approval_version AFTER INSERT ON public.roleplay_qa_correction_approvals
  FOR EACH ROW EXECUTE FUNCTION public.version_qa_correction_approval();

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
  PERFORM 1 FROM public.roleplay_sessions s
    WHERE s.id=NEW.session_id AND s.recruitment_candidate_id=NEW.candidate_id
      AND s.qa_score_id=NEW.original_qa_id AND s.status::text='EVALUATED' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction request session scope unavailable' USING ERRCODE='23514';
  END IF;
  SELECT g.grant_id INTO NEW.requester_grant_id FROM public.rbac_users u JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=u.id
    JOIN public.roleplay_qa_candidate_permissions g ON g.actor_id=u.id AND g.duty=p.duty AND g.grant_epoch=p.grant_epoch
    WHERE u.id=NEW.requested_by AND u.role::text='ADMIN' AND p.duty='request'
      AND g.candidate_id=NEW.candidate_id
      AND NOT pg_catalog.row_security_active('public.roleplay_qa_candidate_permissions'::regclass)
    FOR SHARE OF u,p,g;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction requester permission unavailable' USING ERRCODE='23514';
  END IF;
  -- Overwrite caller timestamps after permission checks; use epoch values
  -- in the digest to avoid dependence on the connection's time zone.
  NEW.created_at:=clock_timestamp();
  NEW.expires_at:=NEW.created_at+public.qa_correction_request_lifetime();
  NEW.payload_digest:=sha256(convert_to(jsonb_build_array(
    'qa-correction-request-v3',NEW.requester_grant_id,extract(epoch FROM NEW.created_at),extract(epoch FROM NEW.expires_at),NEW.request_id,NEW.session_id,NEW.candidate_id,
    NEW.original_qa_id,NEW.expected_revision,NEW.requested_by,NEW.reason,NEW.formula_version,
    NEW.before_dimensions,NEW.before_critical,NEW.before_total,
    NEW.after_dimensions,NEW.after_critical,NEW.after_total)::text,'UTF8'));
  RETURN NEW;
END
$guard$;

CREATE FUNCTION public.guard_qa_correction_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE scope_candidate INTEGER;
  request_actor TEXT;
  request_grant BIGINT;
  entitlement RECORD;
  requester_valid BOOLEAN:=false;
  reviewer_valid BOOLEAN:=false;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'Correction approval is immutable' USING ERRCODE='23514';
  END IF;
  -- Lock the current session before the lifecycle and candidate entitlement.
  SELECT r.candidate_id,r.requested_by,r.requester_grant_id INTO scope_candidate,request_actor,request_grant FROM public.roleplay_qa_correction_requests r
    JOIN public.roleplay_sessions s ON s.id=r.session_id
    WHERE r.request_id=NEW.request_id AND r.candidate_id=s.recruitment_candidate_id
      AND r.original_qa_id=s.qa_score_id AND s.status::text='EVALUATED'
    FOR UPDATE OF s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction approval session scope unavailable' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.roleplay_qa_correction_lifecycle
    WHERE request_id=NEW.request_id AND state='open' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction request is no longer open' USING ERRCODE='23514';
  END IF;
  -- Lock both identities and exact candidate grants in stable actor order.
  -- The requester's original grant, not merely a replacement, must survive.
  FOR entitlement IN
    SELECT u.id AS actor,p.duty,g.grant_id FROM public.rbac_users u
    JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=u.id
    JOIN public.roleplay_qa_candidate_permissions g ON g.actor_id=u.id AND g.duty=p.duty AND g.grant_epoch=p.grant_epoch
    WHERE u.role::text='ADMIN' AND g.candidate_id=scope_candidate
      AND NOT pg_catalog.row_security_active('public.roleplay_qa_candidate_permissions'::regclass)
      AND ((u.id=request_actor AND p.duty='request' AND g.grant_id=request_grant)
        OR (u.id=NEW.approved_by AND p.duty='approve'))
    ORDER BY u.id FOR SHARE OF u,p,g
  LOOP
    IF entitlement.actor=request_actor AND entitlement.duty='request' THEN requester_valid:=true; END IF;
    IF entitlement.actor=NEW.approved_by AND entitlement.duty='approve' THEN
      reviewer_valid:=true;
      NEW.approver_grant_id:=entitlement.grant_id;
    END IF;
  END LOOP;
  IF NOT requester_valid OR NOT reviewer_valid THEN
    RAISE EXCEPTION 'Correction approval entitlement no longer available' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.roleplay_qa_correction_requests r
    WHERE r.request_id=NEW.request_id AND r.expires_at>clock_timestamp()) THEN
    RAISE EXCEPTION 'Correction request expired' USING ERRCODE='23514';
  END IF;
  NEW.approved_at:=clock_timestamp();
  IF NOT EXISTS (SELECT 1 FROM public.roleplay_qa_correction_requests r
    WHERE r.request_id=NEW.request_id AND r.expires_at>NEW.approved_at) THEN
    RAISE EXCEPTION 'Correction request expired' USING ERRCODE='23514';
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
ALTER TABLE public.roleplay_qa_correction_lifecycle ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roleplay_qa_correction_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roleplay_qa_correction_rejections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roleplay_qa_correction_requests,public.roleplay_qa_correction_approvals,public.roleplay_qa_correction_lifecycle,public.roleplay_qa_correction_cancellations,public.roleplay_qa_correction_rejections FROM PUBLIC;
REVOKE ALL ON FUNCTION public.qa_correction_request_lifetime(),public.guard_qa_correction_request(),public.guard_qa_correction_approval(),public.initialize_qa_correction_lifecycle(),public.guard_qa_correction_cancellation(),public.mark_qa_correction_cancelled(),public.guard_qa_correction_rejection(),public.mark_qa_correction_rejected(),public.version_qa_correction_approval() FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.roleplay_qa_correction_requests,public.roleplay_qa_correction_approvals,public.roleplay_qa_correction_lifecycle,public.roleplay_qa_correction_cancellations,public.roleplay_qa_correction_rejections FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION public.qa_correction_request_lifetime(),public.guard_qa_correction_request(),public.guard_qa_correction_approval(),public.initialize_qa_correction_lifecycle(),public.guard_qa_correction_cancellation(),public.mark_qa_correction_cancelled(),public.guard_qa_correction_rejection(),public.mark_qa_correction_rejected(),public.version_qa_correction_approval() FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- These rows are review artifacts only, not executable revisions. They do not
-- authorize a write or change any effective score. No existing revision FK
-- is changed until a separate, tested atomic finalization service is ready.
ROLLBACK;
