-- STAGED ONLY. Not a migration. Never run in production.
BEGIN;
CREATE TABLE public.roleplay_group_creation_requests (
  actor_user_id TEXT NOT NULL CHECK (length(btrim(actor_user_id)) BETWEEN 1 AND 256 AND length(actor_user_id)<=256),
  request_key UUID NOT NULL CHECK (request_key::text ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'),
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  identity JSONB NOT NULL,
  claim_token UUID NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'IN_PROGRESS',
  receipt JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMPTZ,
  PRIMARY KEY (actor_user_id,request_key),
  CHECK ((jsonb_typeof(identity)='object'
    AND identity->>'actorUserId'=actor_user_id AND identity->>'requestKey'=request_key::text
    AND identity->>'payloadHash'=payload_hash
    AND identity->>'recipientType' IN ('selected-candidates','selected-interpreters')
    AND jsonb_typeof(identity->'recipientIds')='array') IS TRUE),
  CHECK ((CASE WHEN jsonb_typeof(identity->'recipientIds')='array'
    THEN jsonb_array_length(identity->'recipientIds') BETWEEN 1 AND 50 ELSE FALSE END) IS TRUE),
  CHECK ((status='IN_PROGRESS' AND receipt IS NULL AND completed_at IS NULL)
    OR ((status IN ('COMPLETED','NO_CREATIONS') AND completed_at IS NOT NULL AND receipt IS NOT NULL
    AND jsonb_typeof(receipt)='object' AND receipt->>'status'=status
    AND jsonb_typeof(receipt->'recipients')='array') IS TRUE))
);
-- Structural constraints only: the server receipt validator checks every ID,
-- scenario count, owner, project binding and derived counter. A future
-- normalized per-session reference design is needed for durable retention.
CREATE FUNCTION public.guard_roleplay_group_creation_request() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'IN_PROGRESS' THEN RAISE EXCEPTION 'Claim must start pending' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Claim retention requires review' USING ERRCODE='23514'; END IF;
  IF OLD.status<>'IN_PROGRESS' OR NEW.status NOT IN ('COMPLETED','NO_CREATIONS') OR
    (NEW.actor_user_id,NEW.request_key,NEW.payload_hash,NEW.identity,NEW.claim_token,NEW.created_at)
    IS DISTINCT FROM
    (OLD.actor_user_id,OLD.request_key,OLD.payload_hash,OLD.identity,OLD.claim_token,OLD.created_at) THEN
    RAISE EXCEPTION 'Claim identity or final result cannot change' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER roleplay_group_creation_request_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.roleplay_group_creation_requests
FOR EACH ROW EXECUTE FUNCTION public.guard_roleplay_group_creation_request();
ALTER TABLE public.roleplay_group_creation_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roleplay_group_creation_requests FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_roleplay_group_creation_request() FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.roleplay_group_creation_requests FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_roleplay_group_creation_request() FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;
-- Only disposable CI may explicitly replace this terminal rollback.
ROLLBACK;
