-- CI FIXTURE ONLY. Never use this file as a migration or production grant script.
-- Existing staged schema and synthetic rows must have been installed by the verifier.
BEGIN;
DO $guard$
BEGIN
  IF current_database() <> 'observed_online_test' OR current_user <> 'postgres'
    OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
  THEN RAISE EXCEPTION 'Disposable CI fixture required'; END IF;
END
$guard$;

CREATE ROLE fixture_presence_writer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
CREATE ROLE fixture_presence_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO fixture_presence_writer,fixture_presence_runtime;
-- Function ownership is distinct from table ownership; RLS stays active.
GRANT SELECT,INSERT,UPDATE ON public.interpreter_online_cursor,public.interpreter_online_month TO fixture_presence_writer;
CREATE POLICY fixture_writer_cursor ON public.interpreter_online_cursor
  FOR ALL TO fixture_presence_writer USING (true) WITH CHECK (true);
CREATE POLICY fixture_writer_month ON public.interpreter_online_month
  FOR ALL TO fixture_presence_writer USING (true) WITH CHECK (true);
CREATE POLICY fixture_runtime_month_read ON public.interpreter_online_month
  FOR SELECT TO fixture_presence_runtime USING (true);
GRANT SELECT (interpreter_id,period_start,observed_ms) ON public.interpreter_online_month TO fixture_presence_runtime;

-- Change only the existing accumulator's execution identity inside this transaction.
-- Its SQL uses qualified application relations and a fixed pg_catalog search path.
GRANT CREATE ON SCHEMA public TO fixture_presence_writer;
ALTER FUNCTION public.record_interpreter_online_observation(integer,timestamptz) OWNER TO fixture_presence_writer;
REVOKE CREATE ON SCHEMA public FROM fixture_presence_writer;
ALTER FUNCTION public.record_interpreter_online_observation(integer,timestamptz) SECURITY DEFINER;
REVOKE ALL ON FUNCTION public.record_interpreter_online_observation(integer,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_interpreter_online_observation(integer,timestamptz) TO fixture_presence_runtime;

DO $acl$
DECLARE external_role text;
BEGIN
  IF pg_has_role('fixture_presence_runtime','fixture_presence_writer','MEMBER')
    OR has_schema_privilege('fixture_presence_runtime','public','CREATE')
    OR has_schema_privilege('fixture_presence_writer','public','CREATE')
    OR has_table_privilege('fixture_presence_writer','public.interpreter_online_cursor','DELETE,TRUNCATE,TRIGGER')
    OR has_table_privilege('fixture_presence_writer','public.interpreter_online_month','DELETE,TRUNCATE,TRIGGER')
  THEN RAISE EXCEPTION 'Unexpected elevated fixture privilege'; END IF;
  FOREACH external_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_function_privilege(external_role,'public.record_interpreter_online_observation(integer,timestamptz)','EXECUTE')
      OR has_any_column_privilege(external_role,'public.interpreter_online_month','SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(external_role,'public.interpreter_online_cursor','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    THEN RAISE EXCEPTION 'Unexpected external privilege'; END IF;
  END LOOP;
END
$acl$;

SET LOCAL ROLE fixture_presence_writer;
DO $writer$
BEGIN
  IF NOT row_security_active('public.interpreter_online_cursor'::regclass)
    OR NOT row_security_active('public.interpreter_online_month'::regclass)
  THEN RAISE EXCEPTION 'Writer must be subject to RLS'; END IF;
END
$writer$;
RESET ROLE;

SET LOCAL ROLE fixture_presence_runtime;
DO $runtime$
DECLARE total bigint;
BEGIN
  IF NOT row_security_active('public.interpreter_online_month'::regclass)
    OR has_table_privilege(current_user,'public.interpreter_online_month','INSERT,UPDATE,DELETE,TRUNCATE')
    OR has_any_column_privilege(current_user,'public.interpreter_online_month','INSERT,UPDATE')
  THEN RAISE EXCEPTION 'Unexpected runtime privilege'; END IF;

  -- Existing fixture interpreter 3 has 60 seconds on October 1.
  IF NOT public.record_interpreter_online_observation(3,'2026-10-01 04:02:00+00') THEN
    RAISE EXCEPTION 'Accumulator failed'; END IF;
  IF public.record_interpreter_online_observation(3,'2026-10-01 04:02:00+00') THEN
    RAISE EXCEPTION 'Deduplication failed'; END IF;
  SELECT observed_ms INTO STRICT total FROM public.interpreter_online_month
    WHERE interpreter_id=3 AND period_start='2026-10-01';
  IF total <> 120000 THEN RAISE EXCEPTION 'Unexpected runtime total'; END IF;

  BEGIN
    PERFORM last_observed_at FROM public.interpreter_online_cursor;
    RAISE EXCEPTION 'Runtime read cursor directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM observation_count FROM public.interpreter_online_month;
    RAISE EXCEPTION 'Runtime read unneeded column';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE public.interpreter_online_month SET observed_ms=0 WHERE interpreter_id=3;
    RAISE EXCEPTION 'Runtime changed totals directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    DELETE FROM public.interpreter_online_month WHERE interpreter_id=3;
    RAISE EXCEPTION 'Runtime deleted totals';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END
$runtime$;
RESET ROLE;

SET LOCAL ROLE authenticated;
DO $client$
BEGIN
  BEGIN
    PERFORM public.record_interpreter_online_observation(3,'2026-10-01 04:03:00+00');
    RAISE EXCEPTION 'External role invoked accumulator';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM observed_ms FROM public.interpreter_online_month;
    RAISE EXCEPTION 'External role read aggregate';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END
$client$;
RESET ROLE;

ROLLBACK;
