-- Read-only diagnostic. Requires the Supabase storage schema.
-- Only the target bucket's configuration and catalog booleans are read.
-- A private bucket and RLS do NOT prove that policies deny external access.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '3s';
SET LOCAL search_path = pg_catalog;
WITH target AS (
  SELECT public,file_size_limit,allowed_mime_types FROM storage.buckets
  WHERE id='recruitment-documents'
), required(mime) AS (
  VALUES ('application/pdf'),('image/png'),('image/jpeg'),('application/msword'),
    ('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
), objects AS (
  SELECT c.oid,c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='storage' AND c.relname='objects' AND c.relkind='r'
)
SELECT json_build_object(
  'bucketPresent',EXISTS(SELECT 1 FROM target),
  'bucketPrivate',EXISTS(SELECT 1 FROM target WHERE public IS FALSE),
  'fileLimitMatches',EXISTS(SELECT 1 FROM target WHERE file_size_limit=10485760),
  'mimeAllowlistMatches',EXISTS(
    SELECT 1 FROM target t WHERE cardinality(t.allowed_mime_types)=5
      AND NOT EXISTS(SELECT 1 FROM required r WHERE NOT coalesce(r.mime=ANY(t.allowed_mime_types),false))
  ),
  'objectRlsEnabled',EXISTS(SELECT 1 FROM objects WHERE relrowsecurity),
  'objectPolicyCount',(SELECT count(*) FROM objects o JOIN pg_policy p ON p.polrelid=o.oid),
  'policyAuthorizationVerified',false
) AS result;
COMMIT;
