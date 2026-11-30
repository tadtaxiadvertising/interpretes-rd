#!/usr/bin/env bash
set -euo pipefail
: "${POSTGRES_CONTAINER:?Expected isolated PostgreSQL service container}"
psql_ci() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d transcription_test "$@"
}
psql_ci <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
SQL
for migration in transcription-quota-ledger transcription-jobs transcription-credential-vault transcription-credential-selection transcription-text-quota; do
  psql_ci --single-transaction -f - < "scripts/migrations/$migration.sql"
done
# Verify rerun safety; never invoke a production connection.
for migration in transcription-quota-ledger transcription-jobs transcription-credential-vault transcription-credential-selection transcription-text-quota; do
  psql_ci --single-transaction -f - < "scripts/migrations/$migration.sql"
done
psql_ci <<'SQL'
DO $check$
DECLARE
  role_name text;
  table_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_schema_privilege(role_name,'transcription_private','USAGE') THEN
      RAISE EXCEPTION 'Unexpected schema privilege: %',role_name;
    END IF;
    FOREACH table_name IN ARRAY ARRAY['quota_reservations','jobs','provider_credentials','provider_selection','text_quota_reservations'] LOOP
      IF has_table_privilege(role_name,'transcription_private.'||table_name,'SELECT,INSERT,UPDATE,DELETE') THEN
        RAISE EXCEPTION 'Unexpected table privilege: %, %',role_name,table_name;
      END IF;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='transcription_private' AND c.relkind='r' AND c.relrowsecurity) <> 5 THEN
    RAISE EXCEPTION 'Expected five RLS-enabled private tables';
  END IF;
END
$check$;
INSERT INTO transcription_private.jobs(id,source_kind,source_id,source_sha256)
VALUES ('11111111-1111-4111-8111-111111111111','roleplay_response','cmtest123',repeat('a',64));
DO $check$
BEGIN
  BEGIN
    INSERT INTO transcription_private.jobs(id,source_kind,source_id,source_sha256)
    VALUES ('22222222-2222-4222-8222-222222222222','roleplay_response','https://example.test/audio',repeat('a',64));
    RAISE EXCEPTION 'Invalid source accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO transcription_private.jobs(id,source_kind,source_id,source_sha256)
    VALUES ('22222222-2222-4222-8222-222222222222','roleplay_response','cmtest123',repeat('a',64));
    RAISE EXCEPTION 'Duplicate source accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE transcription_private.jobs SET status='PROCESSING';
    RAISE EXCEPTION 'Processing without lease accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE transcription_private.jobs SET status='COMPLETED';
    RAISE EXCEPTION 'Completion without result accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END
$check$;
UPDATE transcription_private.jobs
SET status='PROCESSING',lease_token='33333333-3333-4333-8333-333333333333',
    lease_until=statement_timestamp()+interval '5 minutes';
UPDATE transcription_private.jobs
SET status='COMPLETED',lease_token=NULL,lease_until=NULL,provider='groq',
    result='{"text":"synthetic fixture","segments":[]}'::jsonb;
INSERT INTO transcription_private.quota_reservations(provider,audio_seconds) VALUES ('groq',10);
INSERT INTO transcription_private.text_quota_reservations(model,estimated_tokens) VALUES ('openai/gpt-oss-20b',100);
SQL
echo 'Transcription migration and privilege checks passed.'
