#!/usr/bin/env bash
set -euo pipefail
# Disposable CI container only. Never consume DATABASE_URL or hosted credentials.
: "${POSTGRES_CONTAINER:?Set the disposable CI service container ID}"
db=roleplay_topics_test
psql_ci() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"
}
psql_ci <<'SQL'
DO $$ BEGIN
  IF current_database() <> 'roleplay_topics_test' OR to_regclass('public.roleplay_library_topics') IS NOT NULL THEN
    RAISE EXCEPTION 'Requires an empty disposable test database';
  END IF;
END $$;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE fixture_owner NOLOGIN;
CREATE ROLE fixture_app NOLOGIN;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, fixture_app;
GRANT USAGE, CREATE ON SCHEMA public TO fixture_owner;
-- Simulate legacy Supabase default privileges; proposed SQL must revoke them.
ALTER DEFAULT PRIVILEGES FOR ROLE fixture_owner IN SCHEMA public
  GRANT ALL ON TABLES TO anon, authenticated, service_role;
SQL
# Rehearse the exact staged SQL in a transaction, replacing only its final
# COMMIT with ROLLBACK. Reject wrapper drift before sending anything to psql.
staged=docs/staged-sql/roleplay-library-editorial-topics.sql
python3 - "$staged" <<'PY'
import pathlib, sys
lines = pathlib.Path(sys.argv[1]).read_text().splitlines()
statements = [line.strip() for line in lines if line.strip() and not line.lstrip().startswith('--')]
assert statements[0] == 'BEGIN;' and statements[-1] == 'COMMIT;'
assert sum(line.upper() in ('BEGIN;', 'COMMIT;', 'ROLLBACK;') for line in statements) == 2
PY
{
  printf 'SET ROLE fixture_owner;\n'
  sed 's/^COMMIT;$/ROLLBACK;/' "$staged"
  printf '\nRESET ROLE;\n'
} | psql_ci
psql_ci <<'SQL'
DO $topic_check$ BEGIN
  IF to_regclass('public.roleplay_library_topics') IS NOT NULL THEN
    RAISE EXCEPTION 'Schema survived explicit rollback';
  END IF;
END $topic_check$;
SQL
# Force a failure after CREATE/ALTER/REVOKE but before commit; ON_ERROR_STOP
# must terminate the session with an open transaction, which rolls back.
if failure_output=$({
  printf 'SET ROLE fixture_owner;\n'
  sed '/^COMMIT;$/i SELECT 1 / 0;' "$staged"
} | psql_ci -v VERBOSITY=verbose 2>&1); then
  echo 'Expected late installation failure was not observed' >&2
  exit 1
fi
if ! grep -q 'ERROR:  22012:' <<< "$failure_output"; then
  printf '%s\n' "$failure_output" >&2
  echo 'Expected division-by-zero SQLSTATE 22012' >&2
  exit 1
fi
psql_ci <<'SQL'
DO $topic_check$ BEGIN
  IF to_regclass('public.roleplay_library_topics') IS NOT NULL THEN
    RAISE EXCEPTION 'Partial schema survived failed installation';
  END IF;
END $topic_check$;
SQL
# Install unchanged reviewed SQL only inside the disposable CI database.
{
  printf 'SET ROLE fixture_owner;\n'
  cat docs/staged-sql/roleplay-library-editorial-topics.sql
  printf '\nRESET ROLE;\n'
} | psql_ci
psql_ci <<'SQL'
DO $$
DECLARE r text; p text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.roleplay_library_topics'::regclass) THEN
    RAISE EXCEPTION 'RLS disabled';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','fixture_app'] LOOP
    FOREACH p IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
      IF has_table_privilege(r, 'public.roleplay_library_topics', p) THEN
        RAISE EXCEPTION 'Unexpected permission for %: %', r, p;
      END IF;
    END LOOP;
  END LOOP;
END $$;
SET ROLE fixture_owner;
DO $$
DECLARE f text := repeat('a',64); t text; s text;
BEGIN
  INSERT INTO public.roleplay_library_topics(fingerprint,topic,subtopic) VALUES(f,'medical','pharmacy');
  INSERT INTO public.roleplay_library_topics(fingerprint,topic,subtopic) VALUES(f,'finance','banking')
    ON CONFLICT(fingerprint) DO NOTHING;
  SELECT topic,subtopic INTO t,s FROM public.roleplay_library_topics WHERE fingerprint=f;
  IF t IS DISTINCT FROM 'medical' OR s IS DISTINCT FROM 'pharmacy' THEN
    RAISE EXCEPTION 'Initial save overwrote existing category';
  END IF;
  INSERT INTO public.roleplay_library_topics(fingerprint,topic,subtopic) VALUES(f,'finance','banking')
    ON CONFLICT(fingerprint) DO UPDATE SET topic=EXCLUDED.topic,subtopic=EXCLUDED.subtopic,updated_at=now();
  SELECT topic,subtopic INTO t,s FROM public.roleplay_library_topics WHERE fingerprint=f;
  IF t IS DISTINCT FROM 'finance' OR s IS DISTINCT FROM 'banking' THEN
    RAISE EXCEPTION 'Editorial upsert failed';
  END IF;
  BEGIN
    INSERT INTO public.roleplay_library_topics(fingerprint,topic,subtopic) VALUES('invalid','medical','pharmacy');
    RAISE EXCEPTION 'Invalid fingerprint accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  DELETE FROM public.roleplay_library_topics WHERE fingerprint=f;
  IF EXISTS(SELECT 1 FROM public.roleplay_library_topics WHERE fingerprint=f) THEN
    RAISE EXCEPTION 'Clear category failed';
  END IF;
  INSERT INTO public.roleplay_library_topics(fingerprint,topic,subtopic) VALUES(f,'medical','pharmacy');
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM public.roleplay_library_topics;
    RAISE EXCEPTION 'BYPASSRLS role accessed table without grant';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
-- Demonstrate that ordinary DML grants alone do not give a non-owner RLS access.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.roleplay_library_topics TO fixture_app;
SET ROLE fixture_app;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM public.roleplay_library_topics) THEN
    RAISE EXCEPTION 'Non-owner bypassed RLS without policy';
  END IF;
  BEGIN
    INSERT INTO public.roleplay_library_topics(fingerprint,topic,subtopic)
      VALUES(repeat('b',64),'medical','pharmacy');
    RAISE EXCEPTION 'Non-owner inserted without policy';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
-- This role and policy are test fixtures only, NOT deployment instructions.
CREATE POLICY fixture_app_only ON public.roleplay_library_topics
  FOR ALL TO fixture_app USING (true) WITH CHECK (true);
SET ROLE fixture_app;
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.roleplay_library_topics WHERE fingerprint=repeat('a',64)) THEN
    RAISE EXCEPTION 'Dedicated server role could not read';
  END IF;
  INSERT INTO public.roleplay_library_topics(fingerprint,topic,subtopic) VALUES(repeat('b',64),'medical','pharmacy');
  UPDATE public.roleplay_library_topics SET subtopic='emergency' WHERE fingerprint=repeat('b',64);
  IF NOT EXISTS(SELECT 1 FROM public.roleplay_library_topics WHERE fingerprint=repeat('b',64) AND subtopic='emergency') THEN
    RAISE EXCEPTION 'Dedicated server role could not update';
  END IF;
  DELETE FROM public.roleplay_library_topics WHERE fingerprint=repeat('b',64);
  IF EXISTS(SELECT 1 FROM public.roleplay_library_topics WHERE fingerprint=repeat('b',64)) THEN
    RAISE EXCEPTION 'Dedicated server role could not delete';
  END IF;
END $$;
RESET ROLE;
SQL
# Exercise the same read-only catalog query used by the runtime operator command.
check_readiness() {
  local role="$1" expected="$2"
  {
    printf 'SET ROLE %s; BEGIN READ ONLY;\n' "$role"
    cat scripts/ci/roleplay-library-topics-readiness.sql
    printf '\nROLLBACK; RESET ROLE;\n'
  } | psql_ci -qAt | python3 -c '
import json, sys
result = json.load(sys.stdin)
assert result["tableExists"] and result["rlsEnabled"] and result["columnsMatch"]
assert result["fingerprintPrimaryKey"] and result["externalRolesPresent"]
assert result["externalAccessDenied"]
expected = sys.argv[1]
assert result["serverDmlGranted"] == (expected != "denied")
assert result["rlsActiveForServer"] == (expected == "policy")
' "$expected"
}
check_readiness fixture_owner owner
check_readiness fixture_app policy
check_readiness service_role denied
# An accidental duplicate installation must fail closed, not reset saved rows.
if failure_output=$({
  printf 'SET ROLE fixture_owner;\n'
  cat "$staged"
} | psql_ci -v VERBOSITY=verbose 2>&1); then
  echo 'Unexpected success on duplicate schema installation' >&2
  exit 1
fi
if ! grep -q 'ERROR:  42P07:' <<< "$failure_output"; then
  printf '%s\n' "$failure_output" >&2
  echo 'Expected duplicate-table SQLSTATE 42P07' >&2
  exit 1
fi
psql_ci <<'SQL'
DO $topic_check$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.roleplay_library_topics
    WHERE fingerprint=repeat('a',64) AND topic='medical' AND subtopic='pharmacy'
  ) THEN
    RAISE EXCEPTION 'Duplicate installation changed saved category';
  END IF;
END $topic_check$;
SQL
check_readiness fixture_owner owner
echo 'Isolated editorial topics SQL checks passed'

# Rehearse fingerprint-keyed metadata preservation against both actual schemas.
# Never run this phase outside the hosted disposable database fixture.
[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
psql_ci <<'SQL'
DO $$ BEGIN
  IF current_database() <> 'roleplay_topics_test'
    OR to_regclass('public.roleplay_library_archives') IS NOT NULL
    OR (SELECT count(*) FROM public.roleplay_library_topics) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.roleplay_library_topics
      WHERE fingerprint=repeat('a',64) AND topic='medical' AND subtopic='pharmacy') THEN
    RAISE EXCEPTION 'Unexpected disposable metadata fixture';
  END IF;
END $$;
SQL
psql_ci < prisma/migrations/20261112220000_roleplay_library_archives/migration.sql
psql_ci <<'SQL'
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '20s';
-- Fixtures: archived, restored, topic-only, archive-only, absent metadata,
-- and an unrelated catalog record. Keys are entirely synthetic.
INSERT INTO public.roleplay_library_archives(fingerprint,archived_at,archived_by) VALUES
  (repeat('a',64),'2026-01-02 03:04:05.123456+00','fixture-actor'),
  (repeat('b',64),NULL,'fixture-restored'),
  (repeat('d',64),'2026-01-03 00:00:00+00',NULL),
  (repeat('f',64),'2026-01-04 00:00:00+00','fixture-unrelated');
UPDATE public.roleplay_library_topics SET updated_at='2026-01-01 00:00:00.123456+00'
  WHERE fingerprint=repeat('a',64);
INSERT INTO public.roleplay_library_topics(fingerprint,topic,subtopic,updated_at) VALUES
  (repeat('b',64),'finance','banking','2026-01-05 00:00:00.654321+00'),
  (repeat('c',64),'medical','emergency','2026-01-06 00:00:00+00'),
  (repeat('f',64),'medical','pediatrics','2026-01-07 00:00:00+00');

CREATE TEMP TABLE fixture_mapping (
  previous varchar(64) PRIMARY KEY,
  replacement varchar(64) UNIQUE NOT NULL,
  CHECK(previous<>replacement)
) ON COMMIT DROP;
INSERT INTO fixture_mapping VALUES
  (repeat('a',64),repeat('1',64)),
  (repeat('b',64),repeat('2',64)),
  (repeat('c',64),repeat('3',64)),
  (repeat('d',64),repeat('4',64)),
  (repeat('e',64),repeat('5',64));
CREATE TEMP TABLE expected_archives ON COMMIT DROP AS
  SELECT coalesce(m.replacement,a.fingerprint) AS fingerprint,a.archived_at,a.archived_by
  FROM public.roleplay_library_archives a LEFT JOIN fixture_mapping m ON m.previous=a.fingerprint;
CREATE TEMP TABLE expected_topics ON COMMIT DROP AS
  SELECT coalesce(m.replacement,t.fingerprint) AS fingerprint,t.topic,t.subtopic,t.updated_at
  FROM public.roleplay_library_topics t LEFT JOIN fixture_mapping m ON m.previous=t.fingerprint;
CREATE TEMP TABLE original_archives ON COMMIT DROP AS SELECT * FROM public.roleplay_library_archives;
CREATE TEMP TABLE original_topics ON COMMIT DROP AS SELECT * FROM public.roleplay_library_topics;

-- Late collision in the second table must undo the first table's change.
-- This is a synthetic subtransaction, not a production transfer routine.
INSERT INTO public.roleplay_library_topics(fingerprint,topic,subtopic)
  VALUES(repeat('1',64),'finance','credit');
DO $$ BEGIN
  BEGIN
    UPDATE public.roleplay_library_archives SET fingerprint=repeat('1',64) WHERE fingerprint=repeat('a',64);
    UPDATE public.roleplay_library_topics SET fingerprint=repeat('1',64) WHERE fingerprint=repeat('a',64);
    RAISE EXCEPTION 'Expected destination collision';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  IF EXISTS (SELECT * FROM public.roleplay_library_archives EXCEPT ALL SELECT * FROM original_archives)
     OR EXISTS (SELECT * FROM original_archives EXCEPT ALL SELECT * FROM public.roleplay_library_archives)
     OR NOT EXISTS (SELECT 1 FROM public.roleplay_library_topics WHERE fingerprint=repeat('1',64) AND topic='finance' AND subtopic='credit')
  THEN RAISE EXCEPTION 'Collision did not preserve original archive/destination'; END IF;
END $$;
DELETE FROM public.roleplay_library_topics WHERE fingerprint=repeat('1',64);
DO $$ BEGIN
  IF EXISTS (SELECT * FROM public.roleplay_library_topics EXCEPT ALL SELECT * FROM original_topics)
     OR EXISTS (SELECT * FROM original_topics EXCEPT ALL SELECT * FROM public.roleplay_library_topics)
  THEN RAISE EXCEPTION 'Collision changed source topic'; END IF;
END $$;

-- Model only the metadata component of a future coordinated transaction.
-- No catalog sessions or object bytes are present in this database.
DO $$
DECLARE archive_count integer; topic_count integer;
BEGIN
  IF EXISTS (SELECT 1 FROM fixture_mapping m WHERE EXISTS
    (SELECT 1 FROM public.roleplay_library_archives a WHERE a.fingerprint=m.replacement)
    OR EXISTS (SELECT 1 FROM public.roleplay_library_topics t WHERE t.fingerprint=m.replacement)) THEN
    RAISE EXCEPTION 'Occupied fixture destination';
  END IF;
  UPDATE public.roleplay_library_archives a SET fingerprint=m.replacement
    FROM fixture_mapping m WHERE a.fingerprint=m.previous;
  GET DIAGNOSTICS archive_count = ROW_COUNT;
  UPDATE public.roleplay_library_topics t SET fingerprint=m.replacement
    FROM fixture_mapping m WHERE t.fingerprint=m.previous;
  GET DIAGNOSTICS topic_count = ROW_COUNT;
  IF archive_count<>3 OR topic_count<>3 THEN
    RAISE EXCEPTION 'Incorrect metadata transfer counts';
  END IF;
  IF EXISTS (SELECT * FROM public.roleplay_library_archives EXCEPT ALL SELECT * FROM expected_archives)
     OR EXISTS (SELECT * FROM expected_archives EXCEPT ALL SELECT * FROM public.roleplay_library_archives)
     OR EXISTS (SELECT * FROM public.roleplay_library_topics EXCEPT ALL SELECT * FROM expected_topics)
     OR EXISTS (SELECT * FROM expected_topics EXCEPT ALL SELECT * FROM public.roleplay_library_topics)
  THEN RAISE EXCEPTION 'Metadata changed beyond fingerprint'; END IF;
END $$;
ROLLBACK;
-- Verify outer rollback restores the pre-rehearsal topic and empty archive.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.roleplay_library_archives)
    OR (SELECT count(*) FROM public.roleplay_library_topics) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.roleplay_library_topics
      WHERE fingerprint=repeat('a',64) AND topic='medical' AND subtopic='pharmacy')
  THEN RAISE EXCEPTION 'Fixture rollback failed'; END IF;
END $$;
SQL
echo 'Isolated library fingerprint metadata preservation and collision rollback passed'

# A real two-connection rehearsal of archive validation AFTER an advisory
# lock wait. The synthetic catalog pointer stands in for a complete session
# snapshot. This is NOT a production migration or a test of the HTTP route.
[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
race_db() {
  docker exec -i -e "PGAPPNAME=${RACE_APP:-library-race-observer}" "$POSTGRES_CONTAINER" \
    psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"
}
[[ "$(race_db -c "SELECT current_database()='roleplay_topics_test' AND to_regclass('public.fixture_library_snapshot') IS NULL AND NOT EXISTS(SELECT 1 FROM public.roleplay_library_archives) AND (SELECT count(*) FROM public.roleplay_library_topics)=1 AND EXISTS(SELECT 1 FROM public.roleplay_library_topics WHERE fingerprint=repeat('a',64))")" == t ]]
race_db <<'SQL'
CREATE TABLE public.fixture_library_snapshot (
  id integer PRIMARY KEY CHECK(id=1),
  fingerprint varchar(64) NOT NULL
);
INSERT INTO public.fixture_library_snapshot VALUES (1,repeat('b',64));
CREATE TABLE public.fixture_original_topics AS SELECT * FROM public.roleplay_library_topics;
SQL
tmp_race="$(mktemp -d)"
migration_pid=''
archive_pid=''
cleanup_race() {
  if [[ -n "$migration_pid" ]]; then kill "$migration_pid" 2>/dev/null || true; fi
  if [[ -n "$archive_pid" ]]; then kill "$archive_pid" 2>/dev/null || true; fi
  rm -rf -- "$tmp_race"
}
trap cleanup_race EXIT
library_race() {
  local finish="$1" expected_count="$2" expected_key="$3"
  race_db <<'SQL'
DELETE FROM public.roleplay_library_archives WHERE fingerprint IN (repeat('b',64),repeat('c',64));
DELETE FROM public.roleplay_library_topics WHERE fingerprint IN (repeat('b',64),repeat('c',64));
UPDATE public.fixture_library_snapshot SET fingerprint=repeat('b',64) WHERE id=1;
INSERT INTO public.roleplay_library_topics(fingerprint,topic,subtopic,updated_at)
VALUES(repeat('b',64),'medical','pharmacy','2026-01-01 00:00:00.123456+00');
SQL
  mkfifo "$tmp_race/commands"
  exec 3<>"$tmp_race/commands"
  (export RACE_APP=library-migration-first; race_db <"$tmp_race/commands" >"$tmp_race/first.log" 2>&1) &
  migration_pid=$!
  # Acquire both identities in a consistent order before changing the pointer
  # and metadata. All fixture writers use the route's actual lock namespace.
  printf '%s\n' \
    "BEGIN ISOLATION LEVEL READ COMMITTED;" \
    "SET LOCAL statement_timeout='20s';" \
    "SET LOCAL idle_in_transaction_session_timeout='25s';" \
    "SELECT pg_advisory_xact_lock(hashtextextended('roleplay:library:'||repeat('b',64),0));" \
    "SELECT pg_advisory_xact_lock(hashtextextended('roleplay:library:'||repeat('c',64),0));" \
    "UPDATE public.fixture_library_snapshot SET fingerprint=repeat('c',64) WHERE id=1;" \
    "UPDATE public.roleplay_library_topics SET fingerprint=repeat('c',64) WHERE fingerprint=repeat('b',64);" \
    '\echo FIRST_READY' >&3
  local ready=false
  for ((i=0;i<100;i++)); do
    if grep -qx FIRST_READY "$tmp_race/first.log"; then ready=true; break; fi
    sleep .1
  done
  [[ "$ready" == true ]]
  (export RACE_APP=library-archive-second; race_db >"$tmp_race/second.log" 2>&1 <<'SQL'
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL statement_timeout='20s';
\o /dev/null
SELECT pg_advisory_xact_lock(hashtextextended('roleplay:library:'||repeat('b',64),0));
\o
-- A separate statement after the wait gets a fresh READ COMMITTED snapshot.
WITH archived AS (
  INSERT INTO public.roleplay_library_archives(fingerprint,archived_at,archived_by)
  SELECT fingerprint,'2026-01-02 00:00:00+00','fixture-archive-actor'
  FROM public.fixture_library_snapshot WHERE id=1 AND fingerprint=repeat('b',64)
  ON CONFLICT(fingerprint) DO UPDATE SET archived_at=excluded.archived_at,archived_by=excluded.archived_by
  RETURNING 1
)
SELECT count(*) FROM archived;
COMMIT;
SQL
  ) &
  archive_pid=$!
  local blocked=false
  for ((i=0;i<80;i++)); do
    if [[ "$(race_db -c "SELECT EXISTS (SELECT 1 FROM pg_stat_activity s JOIN pg_stat_activity f ON f.pid=ANY(pg_blocking_pids(s.pid)) WHERE s.application_name='library-archive-second' AND f.application_name='library-migration-first')")" == t ]]; then
      blocked=true; break
    fi
    sleep .1
  done
  [[ "$blocked" == true ]]
  printf '%s\n' "$finish;" '\q' >&3
  wait "$migration_pid"; migration_pid=''
  exec 3>&-
  wait "$archive_pid"; archive_pid=''
  [[ "$(cat "$tmp_race/second.log")" == "$expected_count" ]]
  [[ "$(race_db -c "SELECT count(*) FROM public.fixture_library_snapshot WHERE id=1 AND fingerprint=repeat('$expected_key',64)")" == 1 ]]
  [[ "$(race_db -c "SELECT count(*) FROM public.roleplay_library_topics WHERE fingerprint=repeat('$expected_key',64) AND topic='medical' AND subtopic='pharmacy' AND updated_at='2026-01-01 00:00:00.123456+00'")" == 1 ]]
  [[ "$(race_db -c "SELECT count(*) FROM public.roleplay_library_topics WHERE fingerprint IN (repeat('b',64),repeat('c',64))")" == 1 ]]
  [[ "$(race_db -c "SELECT count(*) FROM public.roleplay_library_archives")" == "$expected_count" ]]
  if [[ "$expected_count" == 1 ]]; then
    [[ "$(race_db -c "SELECT count(*) FROM public.roleplay_library_archives WHERE fingerprint=repeat('b',64) AND archived_by='fixture-archive-actor' AND archived_at='2026-01-02 00:00:00+00'")" == 1 ]]
  fi
  rm -f "$tmp_race/commands" "$tmp_race/first.log" "$tmp_race/second.log"
}
library_race COMMIT 0 c
library_race ROLLBACK 1 b
race_db <<'SQL'
DELETE FROM public.roleplay_library_archives WHERE fingerprint IN (repeat('b',64),repeat('c',64));
DELETE FROM public.roleplay_library_topics WHERE fingerprint IN (repeat('b',64),repeat('c',64));
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM public.roleplay_library_archives)
    OR EXISTS(SELECT * FROM public.roleplay_library_topics EXCEPT ALL SELECT * FROM public.fixture_original_topics)
    OR EXISTS(SELECT * FROM public.fixture_original_topics EXCEPT ALL SELECT * FROM public.roleplay_library_topics)
  THEN RAISE EXCEPTION 'Concurrent fixture failed to preserve unrelated metadata'; END IF;
END $$;
DROP TABLE public.fixture_original_topics;
DROP TABLE public.fixture_library_snapshot;
SQL
echo 'Isolated library lock race: migration commit rejects stale archive; rollback permits valid archive'
