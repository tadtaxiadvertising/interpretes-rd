-- DESIGN ONLY. Requires the base archive journal in a disposable database.
-- Fresh journal only: no migration/backfill strategy is approved.
BEGIN;
DO $gate$
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR
     pg_catalog.row_security_active('public.recruitment_archive_events'::regclass) OR
     pg_catalog.row_security_active('public.recruitment_archive_requests'::regclass) THEN
    RAISE EXCEPTION 'Archive binding visibility unavailable' USING ERRCODE='23514';
  END IF;
  LOCK TABLE public.recruitment_archive_events IN ACCESS EXCLUSIVE MODE;
  IF EXISTS(SELECT 1 FROM public.recruitment_archive_events) THEN
    RAISE EXCEPTION 'Archive binding requires an empty event journal' USING ERRCODE='23514';
  END IF;
END
$gate$;
-- Keep the UUID as a single-consumption key (already UNIQUE on events).
-- Use a narrow FK and compare the full payload in a trigger, avoiding a
-- B-tree index on potentially long, multibyte reasons.
ALTER TABLE public.recruitment_archive_events
  ADD CONSTRAINT recruitment_archive_event_request_fk FOREIGN KEY(request_id)
  REFERENCES public.recruitment_archive_requests(request_id);

CREATE FUNCTION public.guard_recruitment_archive_prepared_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE prepared public.recruitment_archive_requests%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR
     pg_catalog.row_security_active('public.recruitment_archive_requests'::regclass) THEN
    RAISE EXCEPTION 'Archive binding visibility unavailable' USING ERRCODE='23514';
  END IF;
  SELECT q.* INTO prepared FROM public.recruitment_archive_requests q WHERE q.request_id=NEW.request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Prepared archive request unavailable' USING ERRCODE='23514'; END IF;
  IF NEW.candidate_id IS DISTINCT FROM prepared.candidate_id OR
     NEW.expected_version IS DISTINCT FROM prepared.expected_version OR
     NEW.operation COLLATE "C" IS DISTINCT FROM prepared.operation COLLATE "C" OR
     NEW.actor_id COLLATE "C" IS DISTINCT FROM prepared.actor_id COLLATE "C" OR
     NEW.expected_grant_id IS DISTINCT FROM prepared.expected_grant_id OR
     NEW.grant_id IS DISTINCT FROM prepared.expected_grant_id OR
     NEW.reason COLLATE "C" IS DISTINCT FROM prepared.reason COLLATE "C" THEN
    RAISE EXCEPTION 'Archive event differs from prepared request' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;
-- Alphabetical ordering runs the base authorization trigger first; it stamps
-- the actual grant, checks current role/eligibility and holds the scope locks.
CREATE TRIGGER recruitment_archive_event_prepared_guard BEFORE INSERT ON public.recruitment_archive_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_recruitment_archive_prepared_binding();
REVOKE ALL ON FUNCTION public.guard_recruitment_archive_prepared_binding() FROM PUBLIC;
DO $acl$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_recruitment_archive_prepared_binding() FROM %I',r);
    END IF;
  END LOOP;
END
$acl$;
ROLLBACK;
