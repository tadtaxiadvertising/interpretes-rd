-- Aggregate-only reconciliation. NOT a deletion list or an object existence proof.
-- Run through psql with ON_ERROR_STOP=1 and an approved audit identity.
-- Never print paths, filenames, document IDs or candidate data.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '5s';
SET LOCAL search_path = pg_catalog;
-- Fail rather than silently report a partial inventory under RLS.
SET LOCAL row_security = off;
WITH gate AS (
  SELECT EXISTS(SELECT 1 FROM storage.buckets WHERE id='recruitment-documents' AND public IS FALSE) AS ready
), refs AS (
  SELECT storage_path AS path, count(*) AS reference_count
  FROM public.recruitment_documents
  WHERE (SELECT ready FROM gate)
  GROUP BY storage_path
), objects AS (
  SELECT name AS path, count(*) AS metadata_count,
    CASE WHEN count(*)=1 THEN min(created_at) END AS created_at,
    CASE WHEN count(*)=1 THEN min(updated_at) END AS updated_at
  FROM storage.objects
  WHERE bucket_id='recruitment-documents' AND (SELECT ready FROM gate)
  GROUP BY name
), compared AS (
  SELECT r.reference_count,o.metadata_count,
    CASE WHEN o.metadata_count IS NULL THEN NULL
      WHEN r.reference_count IS NOT NULL THEN 'referenced'
      WHEN o.path IS NULL OR btrim(o.path)='' OR o.metadata_count<>1
        OR o.created_at IS NULL OR o.updated_at IS NULL
        OR NOT isfinite(o.created_at) OR NOT isfinite(o.updated_at)
        OR o.updated_at<o.created_at
        OR o.created_at>transaction_timestamp() OR o.updated_at>transaction_timestamp() THEN 'unknown'
      WHEN greatest(o.created_at,o.updated_at)>transaction_timestamp()-interval '14 days' THEN 'recent'
      ELSE 'aged'
    END AS classification
  FROM refs r FULL OUTER JOIN objects o ON r.path=o.path
), counts AS (
  SELECT coalesce(sum(reference_count),0) AS document_rows,
    count(*) FILTER (WHERE reference_count IS NOT NULL) AS distinct_reference_keys,
    count(*) FILTER (WHERE reference_count>1) AS multiply_referenced_keys,
    count(*) FILTER (WHERE reference_count IS NOT NULL AND metadata_count IS NULL) AS missing_metadata_keys,
    coalesce(sum(metadata_count),0) AS object_metadata_rows,
    count(*) FILTER (WHERE metadata_count>1) AS duplicate_metadata_keys,
    count(*) FILTER (WHERE classification='referenced') AS referenced_keys,
    count(*) FILTER (WHERE classification='recent') AS recent_keys,
    count(*) FILTER (WHERE classification='unknown') AS unknown_age_keys,
    count(*) FILTER (WHERE classification='aged') AS aged_keys
  FROM compared
)
SELECT json_build_object(
  'mode','read-only',
  'privateBucketVerified',g.ready,
  'inventoryAvailable',g.ready,
  'documentRows',CASE WHEN g.ready THEN c.document_rows END,
  'distinctReferenceKeys',CASE WHEN g.ready THEN c.distinct_reference_keys END,
  'multiplyReferencedKeys',CASE WHEN g.ready THEN c.multiply_referenced_keys END,
  'missingMetadataKeys',CASE WHEN g.ready THEN c.missing_metadata_keys END,
  'objectMetadataRows',CASE WHEN g.ready THEN c.object_metadata_rows END,
  'duplicateMetadataKeys',CASE WHEN g.ready THEN c.duplicate_metadata_keys END,
  'referencedKeys',CASE WHEN g.ready THEN c.referenced_keys END,
  'unreferencedRecentKeys',CASE WHEN g.ready THEN c.recent_keys END,
  'unreferencedUnknownAgeKeys',CASE WHEN g.ready THEN c.unknown_age_keys END,
  'unreferencedAgedReviewCandidates',CASE WHEN g.ready THEN c.aged_keys END,
  'deletionAuthorized',false,
  'objectsDeleted',0
) AS result FROM gate g CROSS JOIN counts c;
COMMIT;
