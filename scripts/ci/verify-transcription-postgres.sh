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
for migration in transcription-quota-ledger transcription-jobs transcription-credential-vault transcription-credential-selection transcription-text-quota transcription-fragments transcription-studio-sources transcription-studio-source-release transcription-studio-batch-fence; do
  psql_ci --single-transaction -f - < "scripts/migrations/$migration.sql"
done
# Verify rerun safety; never invoke a production connection.
for migration in transcription-quota-ledger transcription-jobs transcription-credential-vault transcription-credential-selection transcription-text-quota transcription-fragments transcription-studio-sources transcription-studio-source-release transcription-studio-batch-fence; do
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
    FOREACH table_name IN ARRAY ARRAY['quota_reservations','jobs','provider_credentials','provider_selection','text_quota_reservations','batches','fragments','studio_sources'] LOOP
      IF has_table_privilege(role_name,'transcription_private.'||table_name,'SELECT,INSERT,UPDATE,DELETE') THEN
        RAISE EXCEPTION 'Unexpected table privilege: %, %',role_name,table_name;
      END IF;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='transcription_private' AND c.relkind='r' AND c.relrowsecurity) <> 8 THEN
    RAISE EXCEPTION 'Expected eight RLS-enabled private tables';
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
INSERT INTO transcription_private.batches(id,source_kind,source_id,source_sha256,pcm_sha256,total_samples,chunk_count,language,model)
VALUES ('44444444-4444-4444-8444-444444444444','audio_studio','synthetic',repeat('a',64),repeat('b',64),960000,2,'auto','whisper-large-v3-turbo');
INSERT INTO transcription_private.fragments(batch_id,chunk_index,start_sample,end_sample)
VALUES ('44444444-4444-4444-8444-444444444444',0,0,480000),
       ('44444444-4444-4444-8444-444444444444',1,480000,960000);
UPDATE transcription_private.fragments SET status='PROCESSING',lease_token='55555555-5555-4555-8555-555555555555',
  lease_until=statement_timestamp()+interval '5 minutes' WHERE chunk_index=0;
DO $check$
BEGIN
  BEGIN
    UPDATE transcription_private.fragments SET status='PROCESSING',lease_token='66666666-6666-4666-8666-666666666666',
      lease_until=statement_timestamp()+interval '5 minutes' WHERE chunk_index=1;
    RAISE EXCEPTION 'Second simultaneous fragment accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE transcription_private.fragments SET status='COMPLETED',lease_token=NULL,lease_until=NULL WHERE chunk_index=0;
    RAISE EXCEPTION 'Fragment completion without result accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END
$check$;
UPDATE transcription_private.fragments SET status='COMPLETED',provider='groq',
  result='{"text":"synthetic fixture","segments":[]}'::jsonb,lease_token=NULL,lease_until=NULL WHERE chunk_index=0;
UPDATE transcription_private.fragments SET status='PROCESSING',lease_token='66666666-6666-4666-8666-666666666666',
  lease_until=statement_timestamp()-interval '1 second' WHERE chunk_index=1;
UPDATE transcription_private.fragments SET status='REVIEW_REQUIRED',lease_token=NULL,lease_until=NULL
  WHERE status='PROCESSING' AND lease_until<=statement_timestamp();
DO $check$
BEGIN
  IF (SELECT count(*) FROM transcription_private.fragments WHERE status='COMPLETED')<>1
    OR (SELECT count(*) FROM transcription_private.fragments WHERE status='REVIEW_REQUIRED')<>1 THEN
    RAISE EXCEPTION 'Unexpected fragment recovery state';
  END IF;
END
$check$;
INSERT INTO transcription_private.studio_sources(id,owner_id,format,byte_count,sha256,synthetic_confirmed,status,expires_at)
VALUES ('77777777-7777-4777-8777-777777777777','admin-fixture','wav',4,repeat('c',64),true,'READY',statement_timestamp()+interval '1 hour');
DO $check$
BEGIN
  BEGIN
    INSERT INTO transcription_private.studio_sources(id,owner_id,format,byte_count,sha256,synthetic_confirmed,expires_at)
    VALUES ('88888888-8888-4888-8888-888888888888','admin-fixture','wav',4,repeat('c',64),false,statement_timestamp()+interval '1 hour');
    RAISE EXCEPTION 'Non-synthetic source accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE transcription_private.studio_sources SET expires_at=created_at+interval '25 hours';
    RAISE EXCEPTION 'Excess retention accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT count(*) FROM transcription_private.studio_sources WHERE owner_id='other-admin')<>0 THEN
    RAISE EXCEPTION 'Unexpected fixture owner';
  END IF;
END
$check$;
DO $check$
BEGIN
  BEGIN
    UPDATE transcription_private.studio_sources SET released_at=statement_timestamp()+interval '2 hours';
    RAISE EXCEPTION 'Released active source accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END
$check$;
UPDATE transcription_private.studio_sources SET status='REVOKED',released_at=expires_at+interval '24 hours';
DO $check$
BEGIN
  IF (SELECT count(*) FROM transcription_private.studio_sources WHERE released_at IS NULL)<>0 THEN
    RAISE EXCEPTION 'Verified tombstone still counts as reserved';
  END IF;
  BEGIN
    INSERT INTO transcription_private.studio_sources(id,owner_id,format,byte_count,sha256,synthetic_confirmed,expires_at)
    VALUES ('77777777-7777-4777-8777-777777777777','admin-fixture','wav',4,repeat('c',64),true,statement_timestamp()+interval '1 hour');
    RAISE EXCEPTION 'Reused retired identifier';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END
$check$;
DO $check$
BEGIN
  BEGIN
    INSERT INTO transcription_private.batches(id,source_kind,source_id,source_sha256,pcm_sha256,total_samples,chunk_count,language,model)
    VALUES ('99999999-9999-4999-8999-999999999999','audio_studio','synthetic',repeat('a',64),repeat('b',64),960000,2,'es','whisper-large-v3');
    RAISE EXCEPTION 'Second batch for immutable Studio source accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END
$check$;
SQL
echo 'Transcription migration and privilege checks passed.'
