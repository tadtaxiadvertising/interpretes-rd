-- STAGED ONLY. Requires roleplay-group-creation-requests.sql.
-- Not a migration. Never install against production.
BEGIN;
CREATE TABLE public.roleplay_group_audio_write_claims (
 actor_user_id text NOT NULL,
 request_key uuid NOT NULL,
 slot_order integer NOT NULL CHECK (slot_order BETWEEN 0 AND 24),
 object_path text NOT NULL UNIQUE CHECK (object_path ~ '^base/bulk-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(0|[1-9][0-9]?)\.(mp3|wav|webm|mp4)$'),
 mime text NOT NULL CHECK (mime IN ('audio/mpeg','audio/wav','audio/webm','audio/mp4')),
 size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 15728640),
 sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
 payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
 claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(actor_user_id,request_key,slot_order),
 FOREIGN KEY(actor_user_id,request_key) REFERENCES public.roleplay_group_creation_requests(actor_user_id,request_key)
 ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE FUNCTION public.guard_roleplay_group_audio_write_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $guard$
DECLARE parent public.roleplay_group_creation_requests%ROWTYPE; extension text;
BEGIN
 IF TG_OP<>'INSERT' THEN
   RAISE EXCEPTION 'Group audio claim cannot be recycled' USING ERRCODE='23514';
 END IF;
 SELECT * INTO parent FROM public.roleplay_group_creation_requests
 WHERE actor_user_id=NEW.actor_user_id AND request_key=NEW.request_key FOR UPDATE;
 IF NOT FOUND OR parent.status<>'IN_PROGRESS' OR parent.payload_hash<>NEW.payload_hash OR
   jsonb_typeof(parent.identity->'scenarioCount') IS DISTINCT FROM 'number' OR
   NEW.slot_order >= (parent.identity->>'scenarioCount')::integer OR
   NEW.claimed_at < parent.created_at OR NEW.claimed_at > clock_timestamp() THEN
   RAISE EXCEPTION 'Invalid pending group audio claim' USING ERRCODE='23514';
 END IF;
 extension:=CASE NEW.mime WHEN 'audio/mpeg' THEN 'mp3' WHEN 'audio/wav' THEN 'wav'
   WHEN 'audio/webm' THEN 'webm' WHEN 'audio/mp4' THEN 'mp4' END;
 IF extension IS NULL OR split_part(NEW.object_path,'/',3) IS DISTINCT FROM NEW.slot_order::text||'.'||extension THEN
   RAISE EXCEPTION 'Group audio slot mismatch' USING ERRCODE='23514';
 END IF;
 -- Full digest/path provenance is checked by the trusted application against
 -- canonical intent + private token. The parent does not store the manifest.
 RETURN NEW;
END
$guard$;
CREATE TRIGGER roleplay_group_audio_write_claim_guard BEFORE INSERT OR UPDATE OR DELETE
ON public.roleplay_group_audio_write_claims FOR EACH ROW EXECUTE FUNCTION public.guard_roleplay_group_audio_write_claim();
ALTER TABLE public.roleplay_group_audio_write_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roleplay_group_audio_write_claims FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_roleplay_group_audio_write_claim() FROM PUBLIC;
DO $acl$
DECLARE role_name text;
BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE public.roleplay_group_audio_write_claims FROM %I',role_name);
   EXECUTE format('REVOKE ALL ON FUNCTION public.guard_roleplay_group_audio_write_claim() FROM %I',role_name);
  END IF;
 END LOOP;
END
$acl$;
-- Permanent one-attempt fence, not a lease. No expiry, reset or cleanup.
ROLLBACK;
