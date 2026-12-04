-- DESIGN ONLY. Requires both staged registries; not an active migration.
-- Never apply to production. No historical attribution/backfill is permitted.
BEGIN;
DO $preflight$
BEGIN
  IF EXISTS (SELECT 1 FROM public.roleplay_group_creation_requests) THEN
    RAISE EXCEPTION 'Existing claims require explicit reconciliation before provenance rollout';
  END IF;
END
$preflight$;

-- A group origin is set at session INSERT, not attached to an old session.
-- NULL/NULL is reserved for legacy creation; the future group publisher must
-- always supply both fields inside the transaction that completes its claim.
ALTER TABLE public.roleplay_sessions
  ADD COLUMN group_actor_user_id TEXT,
  ADD COLUMN group_request_key UUID,
  ADD CONSTRAINT roleplay_group_origin_pair CHECK (
    (group_actor_user_id IS NULL AND group_request_key IS NULL)
    OR (group_actor_user_id IS NOT NULL AND group_request_key IS NOT NULL AND sequential_owner_key IS NOT NULL)
  ),
  ADD CONSTRAINT roleplay_group_origin_claim_fk FOREIGN KEY (group_actor_user_id, group_request_key)
    REFERENCES public.roleplay_group_creation_requests(actor_user_id,request_key)
    ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE UNIQUE INDEX roleplay_group_origin_recipient_key ON public.roleplay_sessions
  (group_actor_user_id,group_request_key,sequential_owner_key)
  WHERE group_request_key IS NOT NULL;

CREATE FUNCTION public.guard_roleplay_group_session_origin() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE claim_status TEXT; claim_identity JSONB; recipient_id INTEGER; recipient_type TEXT;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.group_request_key IS NOT NULL THEN
      RAISE EXCEPTION 'Group session retention requires review' USING ERRCODE='23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF (OLD.group_actor_user_id,OLD.group_request_key)
      IS DISTINCT FROM (NEW.group_actor_user_id,NEW.group_request_key) THEN
      RAISE EXCEPTION 'Group origin cannot be changed or retroactively attached' USING ERRCODE='23514';
    END IF;
    IF OLD.group_request_key IS NOT NULL AND
      (OLD.recruitment_candidate_id IS DISTINCT FROM NEW.recruitment_candidate_id OR
       (OLD.recruitment_candidate_id IS NULL AND OLD.interpreter_id IS DISTINCT FROM NEW.interpreter_id)) THEN
      RAISE EXCEPTION 'Group session owner cannot change' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.group_request_key IS NULL AND NEW.group_actor_user_id IS NULL THEN RETURN NEW; END IF;
  SELECT status,identity INTO claim_status,claim_identity
    FROM public.roleplay_group_creation_requests
    WHERE actor_user_id=NEW.group_actor_user_id AND request_key=NEW.group_request_key FOR UPDATE;
  IF NOT FOUND OR claim_status<>'IN_PROGRESS' THEN
    RAISE EXCEPTION 'Group session requires pending origin' USING ERRCODE='23514';
  END IF;
  IF NEW.recruitment_candidate_id IS NOT NULL THEN
    recipient_id:=NEW.recruitment_candidate_id; recipient_type:='selected-candidates';
  ELSE
    recipient_id:=NEW.interpreter_id; recipient_type:='selected-interpreters';
  END IF;
  IF recipient_id IS NULL OR recipient_id<=0 OR
    (claim_identity->>'recipientType'=recipient_type AND
     claim_identity->'recipientIds' @> jsonb_build_array(recipient_id)) IS NOT TRUE THEN
    RAISE EXCEPTION 'Group session owner is not in original selection' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER roleplay_group_session_origin_guard
BEFORE INSERT OR UPDATE OF group_actor_user_id,group_request_key,recruitment_candidate_id,interpreter_id OR DELETE
ON public.roleplay_sessions FOR EACH ROW EXECUTE FUNCTION public.guard_roleplay_group_session_origin();

-- Final receipt must enumerate exactly the sessions belonging to its origin.
-- The existing application receipt validator still checks the complete result
-- set, project bindings, scenario count, and blocked/unavailable semantics.
CREATE FUNCTION public.guard_roleplay_group_receipt_origin() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE linked_count INTEGER; created_count INTEGER;
BEGIN
  IF NEW.status NOT IN ('COMPLETED','NO_CREATIONS') THEN RETURN NEW; END IF;
  IF jsonb_typeof(NEW.receipt->'recipients') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Missing group receipt recipients' USING ERRCODE='23514';
  END IF;
  SELECT count(*) INTO linked_count FROM public.roleplay_sessions
    WHERE group_actor_user_id=NEW.actor_user_id AND group_request_key=NEW.request_key;
  SELECT count(*) INTO created_count FROM jsonb_array_elements(NEW.receipt->'recipients') AS e(value)
    WHERE e.value->>'status'='created';
  IF linked_count<>created_count OR
     (NEW.status='COMPLETED' AND linked_count=0) OR
     (NEW.status='NO_CREATIONS' AND linked_count<>0) OR
     EXISTS (
       SELECT 1 FROM public.roleplay_sessions s
       WHERE s.group_actor_user_id=NEW.actor_user_id AND s.group_request_key=NEW.request_key
       AND (SELECT count(*) FROM jsonb_array_elements(NEW.receipt->'recipients') AS e(value)
         WHERE e.value->>'status'='created' AND e.value->>'sessionId'=s.id
           AND e.value->'recipientId'=to_jsonb(COALESCE(s.recruitment_candidate_id,s.interpreter_id)))<>1
     ) THEN
    RAISE EXCEPTION 'Receipt does not match actual group session origin' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER roleplay_group_receipt_origin_guard
BEFORE UPDATE ON public.roleplay_group_creation_requests
FOR EACH ROW EXECUTE FUNCTION public.guard_roleplay_group_receipt_origin();

-- The group cannot commit newly attributed sessions while leaving its claim
-- pending. The final receipt guard above checks the complete set at CAS.
CREATE FUNCTION public.check_roleplay_group_origin_finalized() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  IF NEW.group_request_key IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.roleplay_group_creation_requests
    WHERE actor_user_id=NEW.group_actor_user_id AND request_key=NEW.group_request_key
      AND status='COMPLETED'
  ) THEN
    RAISE EXCEPTION 'Group session and completed receipt must commit together' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END
$guard$;
CREATE CONSTRAINT TRIGGER roleplay_group_origin_finalized
AFTER INSERT ON public.roleplay_sessions DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.group_request_key IS NOT NULL)
EXECUTE FUNCTION public.check_roleplay_group_origin_finalized();

REVOKE ALL ON FUNCTION public.guard_roleplay_group_session_origin(),
 public.guard_roleplay_group_receipt_origin(),public.check_roleplay_group_origin_finalized() FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_roleplay_group_session_origin(), public.guard_roleplay_group_receipt_origin(), public.check_roleplay_group_origin_finalized() FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- Existing grants on roleplay_sessions are NOT changed here. Before rollout,
-- audit every writer and effective role; origin columns are not public inputs.
-- FK/trigger retention conflicts with existing deletion flows are unresolved.
-- This proposal does not itself authenticate a publisher or verify its token.
ROLLBACK;
