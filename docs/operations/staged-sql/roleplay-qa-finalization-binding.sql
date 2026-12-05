-- DESIGN ONLY. Apply after staged revision, entitlement and approval registries.
-- No production execution, migration, grants or historical backfill authorized.
BEGIN;

-- Rollout must not silently legitimize revisions written without approval.
-- Existing synthetic history is tested separately in a disposable database.
DO $preflight$
BEGIN
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_revisions) THEN
    RAISE EXCEPTION 'Existing QA revisions require explicit reconciliation' USING ERRCODE='23514';
  END IF;
END
$preflight$;

ALTER TABLE public.roleplay_qa_revisions
  ADD CONSTRAINT qa_revision_approved_request_fk FOREIGN KEY(request_id)
  REFERENCES public.roleplay_qa_correction_approvals(request_id) ON UPDATE RESTRICT ON DELETE RESTRICT;

CREATE FUNCTION public.guard_qa_revision_approved_content() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE req public.roleplay_qa_correction_requests%ROWTYPE;
  approval public.roleplay_qa_correction_approvals%ROWTYPE;
  owner_id INTEGER;
  actor_count INTEGER;
BEGIN
  -- Acquire the existing session-first lock before actor checks. The existing
  -- revision guard then checks QA and chain continuity under its own locks.
  SELECT recruitment_candidate_id INTO owner_id FROM public.roleplay_sessions
    WHERE id=NEW.session_id AND qa_score_id=NEW.original_qa_id AND status::text='EVALUATED'
    FOR UPDATE;
  IF NOT FOUND OR owner_id IS NULL THEN
    RAISE EXCEPTION 'Revision session scope unavailable' USING ERRCODE='23514';
  END IF;
  SELECT * INTO req FROM public.roleplay_qa_correction_requests WHERE request_id=NEW.request_id;
  IF NOT FOUND OR req.candidate_id IS DISTINCT FROM owner_id OR
    (req.session_id,req.original_qa_id,req.expected_revision+1,req.requested_by,req.reason,req.formula_version,
     req.before_dimensions,req.before_critical,req.before_total,req.after_dimensions,req.after_critical,req.after_total)
    IS DISTINCT FROM
    (NEW.session_id,NEW.original_qa_id,NEW.revision,NEW.requested_by,NEW.reason,NEW.formula_version,
     NEW.before_dimensions,NEW.before_critical,NEW.before_total,NEW.after_dimensions,NEW.after_critical,NEW.after_total)
  THEN
    RAISE EXCEPTION 'Revision does not match approved request content' USING ERRCODE='23514';
  END IF;
  SELECT * INTO approval FROM public.roleplay_qa_correction_approvals WHERE request_id=NEW.request_id;
  IF NOT FOUND OR approval.requested_by IS DISTINCT FROM req.requested_by OR
    approval.reviewed_digest IS DISTINCT FROM req.payload_digest OR
    approval.approved_by IS DISTINCT FROM NEW.approved_by OR req.requested_by=approval.approved_by
  THEN
    RAISE EXCEPTION 'Revision approval unavailable or mismatched' USING ERRCODE='23514';
  END IF;

  -- Recheck both live entitlements, holding share locks through the write.
  -- Sort immutable actor IDs to reduce lock-order variation between requests.
  PERFORM u.id FROM public.rbac_users u
    JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=u.id
    WHERE u.role::text='ADMIN'
      AND ((u.id=req.requested_by AND p.duty='request') OR (u.id=approval.approved_by AND p.duty='approve'))
    ORDER BY u.id FOR SHARE OF u,p;
  GET DIAGNOSTICS actor_count=ROW_COUNT;
  IF actor_count<>2 THEN
    RAISE EXCEPTION 'Revision actor entitlement no longer available' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;

-- Alphabetically precedes roleplay_qa_revision_guard (which checks the chain
-- and freezes original QA). A rejected approval cannot freeze the original.
CREATE TRIGGER qa_revision_approved_content_guard
  BEFORE INSERT ON public.roleplay_qa_revisions
  FOR EACH ROW EXECUTE FUNCTION public.guard_qa_revision_approved_content();

REVOKE ALL ON FUNCTION public.guard_qa_revision_approved_content() FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_qa_revision_approved_content() FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- This is a database integrity fence, NOT a finalization API. It does not
-- authenticate callers or establish candidate eligibility/recipient locks,
-- historical formula parity, cancellation, expiry or effective-score reads.
ROLLBACK;
