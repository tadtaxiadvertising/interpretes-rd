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
  PERFORM 1 FROM public.roleplay_qa_correction_lifecycle
    WHERE request_id=NEW.request_id AND state='open' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction request is no longer open' USING ERRCODE='23514';
  END IF;
  SELECT * INTO approval FROM public.roleplay_qa_correction_approvals WHERE request_id=NEW.request_id;
  IF NOT FOUND OR approval.requested_by IS DISTINCT FROM req.requested_by OR
    approval.reviewed_digest IS DISTINCT FROM req.payload_digest OR
    approval.approved_by IS DISTINCT FROM NEW.approved_by OR req.requested_by=approval.approved_by
  THEN
    RAISE EXCEPTION 'Revision approval unavailable or mismatched' USING ERRCODE='23514';
  END IF;

  -- Recheck the exact original grants, holding share locks through the write.
  -- A replacement grant cannot revive a pending decision.
  -- Sort immutable actor IDs to reduce lock-order variation between requests.
  PERFORM u.id FROM public.rbac_users u
    JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=u.id
    JOIN public.roleplay_qa_candidate_permissions g ON g.actor_id=u.id AND g.duty=p.duty AND g.grant_epoch=p.grant_epoch
    WHERE u.role::text='ADMIN' AND g.candidate_id=owner_id
      AND NOT pg_catalog.row_security_active('public.roleplay_qa_candidate_permissions'::regclass)
      AND ((u.id=req.requested_by AND p.duty='request' AND g.grant_id=req.requester_grant_id)
        OR (u.id=approval.approved_by AND p.duty='approve' AND g.grant_id=approval.approver_grant_id))
    ORDER BY u.id FOR SHARE OF u,p,g;
  GET DIAGNOSTICS actor_count=ROW_COUNT;
  IF actor_count<>2 THEN
    RAISE EXCEPTION 'Revision actor entitlement no longer available' USING ERRCODE='23514';
  END IF;
  IF req.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'Correction request expired' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;

-- Alphabetically precedes roleplay_qa_revision_guard (which checks the chain
-- and freezes original QA). A rejected approval cannot freeze the original.
CREATE TRIGGER qa_revision_approved_content_guard
  BEFORE INSERT ON public.roleplay_qa_revisions
  FOR EACH ROW EXECUTE FUNCTION public.guard_qa_revision_approved_content();

-- Mark finalized only after actual insertion; a skipped conflict cannot
-- consume an open request. The prior guard holds the lifecycle row lock.
CREATE FUNCTION public.mark_qa_correction_finalized() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  -- Recheck after the original QA guard's locks and the actual insertion.
  -- Expiry is checked at acceptance of the write, not at a later COMMIT.
  IF NOT EXISTS(SELECT 1 FROM public.roleplay_qa_correction_requests r
    WHERE r.request_id=NEW.request_id AND r.expires_at>clock_timestamp()) THEN
    RAISE EXCEPTION 'Correction request expired' USING ERRCODE='23514';
  END IF;
  UPDATE public.roleplay_qa_correction_lifecycle SET state='finalized'
    WHERE request_id=NEW.request_id AND state='open';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction finalization transition unavailable' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END
$guard$;
CREATE TRIGGER qa_revision_mark_finalized AFTER INSERT ON public.roleplay_qa_revisions
  FOR EACH ROW EXECUTE FUNCTION public.mark_qa_correction_finalized();

REVOKE ALL ON FUNCTION public.guard_qa_revision_approved_content(),public.mark_qa_correction_finalized() FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_qa_revision_approved_content(),public.mark_qa_correction_finalized() FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- Read-only receipt for the exact completed operation. No retry INSERT, no
-- candidate summary, and no claim that this is the latest effective grade.
-- The caller must authenticate actor_id; live candidate scope is checked here.
-- Historical receipt access may be explicitly reauthorized; this does not
-- revive an unapplied approval or authorize any new write.
CREATE FUNCTION public.read_qa_revision_receipt(
  k UUID, scope_session TEXT, scope_candidate INTEGER, reviewed BYTEA, actor_id TEXT
) RETURNS TABLE(request_id UUID, session_id TEXT, original_qa_id INTEGER,
  revision INTEGER, after_total INTEGER, created_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $receipt$
  SELECT v.request_id,v.session_id,v.original_qa_id,v.revision,v.after_total,v.created_at
  FROM public.roleplay_qa_revisions v
  JOIN public.roleplay_qa_correction_requests r ON r.request_id=v.request_id
  JOIN public.roleplay_qa_correction_approvals a ON a.request_id=r.request_id
  JOIN public.roleplay_qa_correction_lifecycle l ON l.request_id=r.request_id AND l.state='finalized'
  JOIN public.roleplay_sessions s ON s.id=v.session_id AND s.qa_score_id=v.original_qa_id
  JOIN public.qa_scores q ON q.id=v.original_qa_id
  JOIN public.rbac_users u ON u.id=a.approved_by
  JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=u.id
  JOIN public.roleplay_qa_candidate_permissions g ON g.actor_id=u.id AND g.duty=p.duty AND g.grant_epoch=p.grant_epoch AND g.candidate_id=r.candidate_id
  -- Positional parameters avoid SQL function argument/column shadowing.
  WHERE v.request_id=$1 AND v.session_id=$2 AND r.candidate_id=$3
    AND s.recruitment_candidate_id=$3
    AND octet_length($4)=32 AND r.payload_digest=$4
    AND a.reviewed_digest=r.payload_digest AND a.requested_by=r.requested_by
    AND a.approved_by=$5 AND u.role::text='ADMIN' AND p.duty='approve'
    AND q.roleplay_revision_frozen AND q.production_log_id IS NULL
    AND (r.session_id,r.original_qa_id,r.expected_revision+1,r.requested_by,a.approved_by,
         r.reason,r.formula_version,r.before_dimensions,r.before_critical,r.before_total,
         r.after_dimensions,r.after_critical,r.after_total)
      IS NOT DISTINCT FROM
        (v.session_id,v.original_qa_id,v.revision,v.requested_by,v.approved_by,
         v.reason,v.formula_version,v.before_dimensions,v.before_critical,v.before_total,
         v.after_dimensions,v.after_critical,v.after_total)
    AND NOT pg_catalog.row_security_active('public.roleplay_qa_revisions'::regclass)
    AND NOT pg_catalog.row_security_active('public.roleplay_qa_correction_requests'::regclass)
    AND NOT pg_catalog.row_security_active('public.roleplay_qa_correction_approvals'::regclass)
    AND NOT pg_catalog.row_security_active('public.roleplay_qa_correction_lifecycle'::regclass)
    AND NOT pg_catalog.row_security_active('public.roleplay_sessions'::regclass)
    AND NOT pg_catalog.row_security_active('public.qa_scores'::regclass)
    AND NOT pg_catalog.row_security_active('public.rbac_users'::regclass)
    AND NOT pg_catalog.row_security_active('public.roleplay_qa_actor_permissions'::regclass)
    AND NOT pg_catalog.row_security_active('public.roleplay_qa_candidate_permissions'::regclass)
$receipt$;
REVOKE ALL ON FUNCTION public.read_qa_revision_receipt(UUID,TEXT,INTEGER,BYTEA,TEXT) FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.read_qa_revision_receipt(UUID,TEXT,INTEGER,BYTEA,TEXT) FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- This is a database integrity fence, NOT a finalization API. It does not
-- authenticate callers or establish candidate eligibility/recipient locks,
-- historical formula parity or effective-score reads.
ROLLBACK;
