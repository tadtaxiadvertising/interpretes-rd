#!/usr/bin/env bash
set -euo pipefail
[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true ]]
: "${POSTGRES_CONTAINER:?Dedicated PostgreSQL container required}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
db() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d observed_online_test "$@"
}
[[ "$(db -c 'SELECT current_database()')" == observed_online_test ]]
[[ "$(db -c "SELECT to_regclass('public.interpreters') IS NULL AND to_regclass('public.interpreter_online_month') IS NULL")" == t ]]
db <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;
CREATE TABLE public.interpreters(id integer PRIMARY KEY);
INSERT INTO public.interpreters VALUES(1),(2),(3);
SQL
schema="$root/docs/operations/staged-sql/interpreter-observed-online.sql"
readiness="$root/scripts/ci/observed-online-readiness.sql"
storage_readiness="$root/scripts/ci/recruitment-document-storage-readiness.sql"
db < "$readiness" | jq -e '.tablesPresent == false and .columnsMatch == false and .externalTableAccessDenied == false and .externalFunctionAccessDenied == false' >/dev/null
db < "$schema"
[[ "$(db -c "SELECT to_regclass('public.interpreter_online_cursor') IS NULL AND to_regclass('public.interpreter_online_month') IS NULL")" == t ]]
# Commit only inside this disposable database, to test independent connections.
{ sed '$d' "$schema"; echo 'COMMIT;'; } | db
db <<'SQL'
DO $test$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(role_name,'public.interpreter_online_cursor','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_table_privilege(role_name,'public.interpreter_online_month','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_function_privilege(role_name,'public.record_interpreter_online_observation(integer,timestamptz)','EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected client ACL'; END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_class WHERE oid IN ('public.interpreter_online_cursor'::regclass,'public.interpreter_online_month'::regclass) AND relrowsecurity)<>2 THEN
    RAISE EXCEPTION 'Missing RLS'; END IF;
  IF NOT public.record_interpreter_online_observation(1,'2026-10-01 03:59:30+00') THEN RAISE EXCEPTION 'First receipt rejected'; END IF;
  IF NOT public.record_interpreter_online_observation(1,'2026-10-01 04:00:30+00') THEN RAISE EXCEPTION 'Boundary receipt rejected'; END IF;
  IF public.record_interpreter_online_observation(1,'2026-10-01 04:00:30+00') OR public.record_interpreter_online_observation(1,'2026-10-01 04:00:15+00') THEN RAISE EXCEPTION 'Replay accepted'; END IF;
  PERFORM public.record_interpreter_online_observation(1,'2026-10-01 04:02:00+00');
  PERFORM public.record_interpreter_online_observation(1,'2026-10-01 04:03:30.001+00');
  PERFORM public.record_interpreter_online_observation(2,'2026-10-01 04:00:00+00');
  IF (SELECT observed_ms FROM public.interpreter_online_month WHERE interpreter_id=1 AND period_start='2026-09-01') IS DISTINCT FROM 30000::bigint
    OR (SELECT observed_ms FROM public.interpreter_online_month WHERE interpreter_id=1 AND period_start='2026-10-01') IS DISTINCT FROM 120000::bigint
    OR (SELECT observation_count FROM public.interpreter_online_month WHERE interpreter_id=1 AND period_start='2026-10-01') IS DISTINCT FROM 3::bigint
    OR (SELECT observed_ms FROM public.interpreter_online_month WHERE interpreter_id=2) IS DISTINCT FROM 0::bigint
    THEN RAISE EXCEPTION 'Monthly total mismatch'; END IF;
  BEGIN
    PERFORM public.record_interpreter_online_observation(1,clock_timestamp()+interval '1 day');
    RAISE EXCEPTION 'Future receipt accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN
    PERFORM public.record_interpreter_online_observation(999,'2026-10-01 04:00:00+00');
    RAISE EXCEPTION 'Unknown interpreter accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END
$test$;
SQL
# Catalog diagnostics must detect both effective permissions and unsafe defaults.
db < "$readiness" | jq -e '.tablesPresent and .columnsMatch and .primaryKeysMatch and .rlsEnabled and .noTablePolicies and .functionContractMatches and .externalRolesPresent and .externalTableAccessDenied and .externalFunctionAccessDenied and .runtimeTableDmlGranted and .runtimeFunctionExecuteGranted and .runtimeElevatedRole and .runtimeOwnsTarget and (.runtimeRlsActive == false)' >/dev/null
db -c 'GRANT SELECT (observed_ms) ON public.interpreter_online_month TO authenticated'
db < "$readiness" | jq -e '.externalTableAccessDenied == false' >/dev/null
db -c 'REVOKE SELECT (observed_ms) ON public.interpreter_online_month FROM authenticated; GRANT EXECUTE ON FUNCTION public.record_interpreter_online_observation(integer,timestamptz) TO PUBLIC'
db < "$readiness" | jq -e '.externalTableAccessDenied and (.externalFunctionAccessDenied == false)' >/dev/null
db -c 'REVOKE EXECUTE ON FUNCTION public.record_interpreter_online_observation(integer,timestamptz) FROM PUBLIC'
# Synthetic Storage metadata only; no objects or personal documents.
db <<'SQL'
CREATE SCHEMA storage;
CREATE TABLE storage.buckets(id text PRIMARY KEY,public boolean,file_size_limit bigint,allowed_mime_types text[]);
CREATE TABLE storage.objects(id integer PRIMARY KEY);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
SQL
db < "$storage_readiness" | jq -e '.bucketPresent == false and .bucketPrivate == false and .policyAuthorizationVerified == false' >/dev/null
db <<'SQL'
INSERT INTO storage.buckets VALUES('recruitment-documents',false,10485760,ARRAY['application/pdf','image/png','image/jpeg','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document']);
SQL
db < "$storage_readiness" | jq -e '.bucketPresent and .bucketPrivate and .fileLimitMatches and .mimeAllowlistMatches and .objectRlsEnabled and (.policyAuthorizationVerified == false)' >/dev/null
db -c "UPDATE storage.buckets SET public=true,allowed_mime_types=ARRAY['application/pdf']"
db < "$storage_readiness" | jq -e '.bucketPresent and (.bucketPrivate == false) and (.mimeAllowlistMatches == false)' >/dev/null
# Reconcile only synthetic document references and Storage metadata.
inventory="$root/scripts/ci/recruitment-document-inventory.sql"
db <<'SQL'
ALTER TABLE storage.objects ADD COLUMN bucket_id text, ADD COLUMN name text,
  ADD COLUMN created_at timestamptz, ADD COLUMN updated_at timestamptz;
CREATE TABLE public.recruitment_documents(storage_path text NOT NULL);
INSERT INTO public.recruitment_documents VALUES ('fixture/held.pdf'),('fixture/held.pdf'),('fixture/missing.pdf');
INSERT INTO storage.objects VALUES
  (1,'recruitment-documents','fixture/held.pdf',now()-interval '30 days',now()-interval '30 days'),
  (2,'recruitment-documents','fixture/aged.pdf',now()-interval '30 days',now()-interval '20 days'),
  (3,'recruitment-documents','fixture/recent.pdf',now()-interval '30 days',now()-interval '1 day'),
  (4,'recruitment-documents','fixture/unknown.pdf',NULL,now()-interval '30 days'),
  (5,'recruitment-documents','fixture/future.pdf',now()+interval '1 day',now()+interval '1 day'),
  (6,'recruitment-documents','fixture/duplicate.pdf',now()-interval '30 days',now()-interval '30 days'),
  (7,'recruitment-documents','fixture/duplicate.pdf',now()-interval '30 days',now()-interval '30 days'),
  (8,'other-bucket','fixture/missing.pdf',now()-interval '30 days',now()-interval '30 days');
SQL
db < "$inventory" | jq -e '(.inventoryAvailable == false) and (.documentRows == null) and (.deletionAuthorized == false)' >/dev/null
db -c "UPDATE storage.buckets SET public=false WHERE id='recruitment-documents'"
db < "$inventory" | jq -e '.inventoryAvailable and (.documentRows == 3) and (.distinctReferenceKeys == 2) and (.multiplyReferencedKeys == 1) and (.missingMetadataKeys == 1) and (.objectMetadataRows == 7) and (.duplicateMetadataKeys == 1) and (.referencedKeys == 1) and (.unreferencedRecentKeys == 1) and (.unreferencedUnknownAgeKeys == 3) and (.unreferencedAgedReviewCandidates == 1) and (.deletionAuthorized == false) and (.objectsDeleted == 0)' >/dev/null
[[ "$(db -c 'SELECT count(*) FROM storage.objects')" == 8 ]]
[[ "$(db -c 'SELECT count(*) FROM public.recruitment_documents')" == 3 ]]
# Separate concurrent connections: same receipt must contribute once.
db -c "SELECT public.record_interpreter_online_observation(3,'2026-10-01 04:00:00+00')" >/dev/null
db -c "BEGIN; SELECT public.record_interpreter_online_observation(3,'2026-10-01 04:01:00+00'); SELECT pg_sleep(1); COMMIT;" >/dev/null &
first=$!
db -c "SELECT public.record_interpreter_online_observation(3,'2026-10-01 04:01:00+00')" >/dev/null &
second=$!
wait "$first"
wait "$second"
[[ "$(db -c 'SELECT observed_ms::text || chr(58) || observation_count::text FROM public.interpreter_online_month WHERE interpreter_id=3')" == 60000:2 ]]
db -c "BEGIN; SELECT public.record_interpreter_online_observation(3,'2026-10-01 04:02:00+00'); ROLLBACK;" >/dev/null
[[ "$(db -c 'SELECT observed_ms FROM public.interpreter_online_month WHERE interpreter_id=3')" == 60000 ]]
[[ "$(db -c "SELECT last_observed_at='2026-10-01 04:01:00+00' FROM public.interpreter_online_cursor WHERE interpreter_id=3")" == t ]]
# Rehearse a restricted execution model, then prove the fixture rolled back.
db < "$root/scripts/ci/verify-observed-online-roles.sql"
[[ "$(db -c "SELECT count(*) FROM pg_roles WHERE rolname IN ('fixture_presence_writer','fixture_presence_runtime')")" == 0 ]]
[[ "$(db -c "SELECT prosecdef FROM pg_proc WHERE oid='public.record_interpreter_online_observation(integer,timestamptz)'::regprocedure")" == f ]]
[[ "$(db -c 'SELECT observed_ms FROM public.interpreter_online_month WHERE interpreter_id=3')" == 60000 ]]
echo 'Isolated presence persistence checks passed'
