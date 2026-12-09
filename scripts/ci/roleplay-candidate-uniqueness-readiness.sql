-- Read-only diagnostic. No candidate identifiers, credentials or migration logs.
-- Run against the independently verified target, using a role with full visibility.
-- A missing or inaccessible history table is an error, not evidence of absence.
WITH active AS (
  SELECT recruitment_candidate_id, count(*) AS n
  FROM public.roleplay_sessions
  WHERE recruitment_candidate_id IS NOT NULL
    AND status IN ('DRAFT','INVITED','STARTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW')
  GROUP BY recruitment_candidate_id
), expected_index AS (
  SELECT i.indisunique AS unique_index, i.indisvalid AS valid,
    i.indisready AS ready, i.indislive AS live,
    i.indnkeyatts AS key_columns, i.indnatts AS total_columns,
    am.amname AS access_method,
    pg_catalog.pg_get_indexdef(i.indexrelid,1,true) AS first_key,
    pg_catalog.pg_get_expr(i.indpred,i.indrelid) AS predicate
  FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_class idx ON idx.oid=i.indexrelid
  JOIN pg_catalog.pg_am am ON am.oid=idx.relam
  WHERE i.indrelid='public.roleplay_sessions'::regclass
    AND idx.relname='roleplay_candidate_active_session_key'
), history AS (
  SELECT count(*) AS records,
    count(*) FILTER(WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS finished,
    count(*) FILTER(WHERE rolled_back_at IS NOT NULL) AS rolled_back,
    count(*) FILTER(WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS unfinished
  FROM public._prisma_migrations
  WHERE migration_name='20261026_roleplay_candidate_active_session_unique'
)
SELECT
  NOT pg_catalog.row_security_active('public.roleplay_sessions'::regclass)
    AND NOT pg_catalog.row_security_active('public._prisma_migrations'::regclass) AS full_row_visibility,
  (SELECT count(*) FROM active) AS active_candidates,
  (SELECT coalesce(sum(n),0) FROM active) AS active_sessions,
  (SELECT count(*) FROM active WHERE n>1) AS duplicate_candidates,
  (SELECT coalesce(max(n),0) FROM active) AS maximum_active_per_candidate,
  (SELECT coalesce(jsonb_agg(to_jsonb(expected_index)),'[]'::jsonb) FROM expected_index) AS index_metadata,
  (SELECT to_jsonb(history) FROM history) AS migration_history,
  false AS activation_authorized;
