-- Synthetic fixture ONLY. Run in the dedicated PostgreSQL 17 service in CI.
-- This is not a production migration or an approved relocation procedure.
\set ON_ERROR_STOP on
DO $guard$
BEGIN
  IF current_database() <> 'assignment_extension_test'
     OR current_setting('server_version_num')::integer / 10000 <> 17
     OR EXISTS (SELECT 1 FROM pg_extension WHERE extname='btree_gist')
     OR to_regclass('public.interpreter_account_assignments') IS NOT NULL
     OR to_regclass('public.assignment_overlap_fixture') IS NOT NULL THEN
    RAISE EXCEPTION 'Dedicated empty PostgreSQL 17 assignment fixture required';
  END IF;
END
$guard$;

BEGIN;
CREATE SCHEMA extensions;
CREATE EXTENSION btree_gist WITH SCHEMA public;
CREATE TABLE public.assignment_overlap_fixture (
  interpreter_id integer NOT NULL,
  account_id integer NOT NULL,
  starts_at date NOT NULL,
  ends_at date,
  CONSTRAINT assignments_no_overlap EXCLUDE USING gist (
    interpreter_id WITH =,
    account_id WITH =,
    daterange(starts_at, COALESCE(ends_at + 1, 'infinity'::date), '[)') WITH &&
  )
);
CREATE ROLE assignment_fixture_writer NOLOGIN;
GRANT USAGE ON SCHEMA public TO assignment_fixture_writer;
GRANT SELECT, INSERT, UPDATE ON public.assignment_overlap_fixture TO assignment_fixture_writer;
CREATE TEMP TABLE fixture_identity AS
SELECT c.oid AS constraint_oid, c.conindid AS index_oid, e.oid AS extension_oid
FROM pg_constraint c CROSS JOIN pg_extension e
WHERE c.conrelid='public.assignment_overlap_fixture'::regclass
  AND c.conname='assignments_no_overlap' AND e.extname='btree_gist';
COMMIT;

-- Exercise the exact same boundary and update behavior before and after
-- relocation using a non-owner role with no explicit access to extensions.
CREATE PROCEDURE pg_temp.verify_assignment_overlap(base_id integer)
LANGUAGE plpgsql SECURITY INVOKER AS $test$
DECLARE constraint_name_seen text;
BEGIN
  INSERT INTO public.assignment_overlap_fixture VALUES
    (base_id,1,'2030-01-01','2030-01-31'),
    (base_id,1,'2030-02-01','2030-02-28'),
    (base_id,2,'2030-01-15','2030-02-01'),
    (base_id+1,1,'2030-01-15','2030-02-01'),
    (base_id,1,'2030-03-01',NULL);
  BEGIN
    INSERT INTO public.assignment_overlap_fixture VALUES
      (base_id,1,'2030-01-31','2030-01-31');
    RAISE EXCEPTION 'Inclusive end date accepted a conflicting assignment';
  EXCEPTION WHEN exclusion_violation THEN
    GET STACKED DIAGNOSTICS constraint_name_seen = CONSTRAINT_NAME;
    IF constraint_name_seen IS DISTINCT FROM 'assignments_no_overlap' THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO public.assignment_overlap_fixture VALUES
      (base_id,1,'2031-01-01','2031-01-02');
    RAISE EXCEPTION 'Open-ended range accepted a conflicting assignment';
  EXCEPTION WHEN exclusion_violation THEN
    GET STACKED DIAGNOSTICS constraint_name_seen = CONSTRAINT_NAME;
    IF constraint_name_seen IS DISTINCT FROM 'assignments_no_overlap' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.assignment_overlap_fixture SET starts_at='2030-01-31'
      WHERE interpreter_id=base_id AND account_id=1 AND starts_at='2030-02-01';
    RAISE EXCEPTION 'Conflicting update accepted';
  EXCEPTION WHEN exclusion_violation THEN
    GET STACKED DIAGNOSTICS constraint_name_seen = CONSTRAINT_NAME;
    IF constraint_name_seen IS DISTINCT FROM 'assignments_no_overlap' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.assignment_overlap_fixture
      WHERE interpreter_id IN (base_id,base_id+1)) <> 5 THEN
    RAISE EXCEPTION 'Unexpected fixture row count';
  END IF;
END
$test$;
-- First exercise the fixture as the owner; separate writer test below
-- proves that existing-index enforcement survives for restricted clients.
BEGIN;
CALL pg_temp.verify_assignment_overlap(100);
COMMIT;

BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';
ALTER EXTENSION btree_gist SET SCHEMA extensions;
DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM fixture_identity f JOIN pg_constraint c ON c.oid=f.constraint_oid
    JOIN pg_index i ON i.indexrelid=f.index_oid AND c.conindid=i.indexrelid
    JOIN pg_extension e ON e.oid=f.extension_oid
    JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE c.convalidated AND i.indisvalid AND i.indisready AND n.nspname='extensions'
  ) THEN RAISE EXCEPTION 'Relocation changed constraint identity or index validity'; END IF;
  IF has_schema_privilege('assignment_fixture_writer','extensions','USAGE') THEN
    RAISE EXCEPTION 'Fixture writer unexpectedly has extension schema usage';
  END IF;
END
$check$;
CALL pg_temp.verify_assignment_overlap(200);
SET LOCAL ROLE assignment_fixture_writer;
SET LOCAL search_path=pg_catalog,public;
INSERT INTO public.assignment_overlap_fixture VALUES (300,1,'2030-01-01','2030-01-31');
DO $writer$
DECLARE seen text;
BEGIN
  BEGIN
    INSERT INTO public.assignment_overlap_fixture VALUES (300,1,'2030-01-31','2030-02-01');
    RAISE EXCEPTION 'Restricted writer bypassed overlap guard';
  EXCEPTION WHEN exclusion_violation THEN
    GET STACKED DIAGNOSTICS seen = CONSTRAINT_NAME;
    IF seen IS DISTINCT FROM 'assignments_no_overlap' THEN RAISE; END IF;
  END;
END
$writer$;
RESET ROLE;
-- Check future DDL using an explicitly controlled search path.
SET LOCAL search_path=pg_catalog,public,extensions;
CREATE TABLE public.assignment_rebuild_fixture (
  interpreter_id integer NOT NULL, account_id integer NOT NULL,
  starts_at date NOT NULL, ends_at date,
  CONSTRAINT assignments_rebuild_no_overlap EXCLUDE USING gist (
    interpreter_id WITH =, account_id WITH =,
    daterange(starts_at, COALESCE(ends_at + 1, 'infinity'::date), '[)') WITH &&
  )
);
INSERT INTO public.assignment_rebuild_fixture VALUES (1,1,'2030-01-01',NULL);
DO $rebuild$
BEGIN
  BEGIN
    INSERT INTO public.assignment_rebuild_fixture VALUES (1,1,'2031-01-01',NULL);
    RAISE EXCEPTION 'Rebuilt constraint accepted overlap';
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;
END
$rebuild$;
ROLLBACK;

DO $rollback$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM fixture_identity f JOIN pg_constraint c ON c.oid=f.constraint_oid
    JOIN pg_index i ON i.indexrelid=f.index_oid AND c.conindid=i.indexrelid
    JOIN pg_extension e ON e.oid=f.extension_oid
    JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE c.convalidated AND i.indisvalid AND i.indisready AND n.nspname='public'
  ) OR to_regclass('public.assignment_rebuild_fixture') IS NOT NULL
    OR (SELECT count(*) FROM public.assignment_overlap_fixture) <> 5 THEN
    RAISE EXCEPTION 'Relocation rollback did not preserve original fixture';
  END IF;
END
$rollback$;
BEGIN;
CALL pg_temp.verify_assignment_overlap(400);
ROLLBACK;
\echo 'Isolated PostgreSQL 17 assignment extension relocation and rollback checks passed.'
