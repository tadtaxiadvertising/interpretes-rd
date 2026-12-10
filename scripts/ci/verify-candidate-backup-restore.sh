#!/usr/bin/env bash
# CI-only synthetic recovery rehearsal. Run inside a fresh network-disabled
# postgres:16 container, with ONLY the reviewed migration mounted read-only.
set -Eeuo pipefail
umask 077
if [[ "${CI:-}" != "true" || "${NODE_ENV:-}" == "production" || "${CI_ISOLATED_RESTORE:-}" != "true" ]]; then
  echo 'Isolated disposable restore rehearsal required.' >&2
  exit 1
fi
if [[ "$(id -u)" != 0 || ! -f /migration.sql || ! -x "$(command -v gosu)" ]]; then
  echo 'Expected isolated PostgreSQL container and migration fixture.' >&2
  exit 1
fi
expected='bfc01b9338a9da049ba20901446be0a778415c84570d1ad1d5f9cf172312d498'
actual="$(sha256sum /migration.sql | cut -d ' ' -f 1)"
[[ "$actual" == "$expected" ]] || { echo 'Reviewed migration checksum mismatch.' >&2; exit 1; }
tmp="$(mktemp -d /tmp/ci-candidate-restore.XXXXXXXX)"
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -f "$tmp/data/postmaster.pid" ]]; then
    gosu postgres pg_ctl -D "$tmp/data" -m fast -w stop >/dev/null 2>&1 || status=1
  fi
  rm -rf -- "$tmp" || status=1
  exit "$status"
}
trap cleanup EXIT
mkdir "$tmp/socket"
chown -R postgres:postgres "$tmp"
chmod 700 "$tmp/socket"
gosu postgres initdb -D "$tmp/data" --auth-local=trust --auth-host=reject --no-locale --encoding=UTF8 >/dev/null
gosu postgres pg_ctl -D "$tmp/data" -l "$tmp/server.log" \
  -o "-c listen_addresses='' -c unix_socket_directories=$tmp/socket -c unix_socket_permissions=0700" -w start >/dev/null
# Ignore any inherited connection overrides; every command uses this fresh
# private Unix socket, not a URL, remote host or existing application DB.
unset PGSERVICE PGSERVICEFILE PGPASSWORD PGPASSFILE PGHOSTADDR PGOPTIONS PGSSLMODE
export PGHOST="$tmp/socket" PGPORT=5432 PGUSER=postgres PGDATABASE=postgres
query() {
  psql -X -q -v ON_ERROR_STOP=1 -d "$1" "${@:2}"
}
[[ "$(query postgres -Atc "SELECT current_setting('server_version_num')::int / 10000")" == 16 ]]
[[ "$(query postgres -Atc "SELECT inet_server_addr() IS NULL AND current_setting('listen_addresses') = ''")" == t ]]
createdb --template=template0 ci_backup_source
createdb --template=template0 ci_backup_restored
createdb --template=template0 ci_backup_rejected
query ci_backup_source <<'SQL'
CREATE TYPE public."RoleplayStatus" AS ENUM
  ('DRAFT','INVITED','STARTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW',
   'EVALUATED','PASSED','FAILED','EXPIRED','CANCELLED');
CREATE TABLE public.roleplay_sessions (
  id text PRIMARY KEY,
  recruitment_candidate_id integer,
  status public."RoleplayStatus" NOT NULL
);
INSERT INTO public.roleplay_sessions VALUES
  ('ci-active', 1, 'STARTED'),
  ('ci-terminal', 1, 'PASSED'),
  ('ci-unassigned', NULL, 'DRAFT');
CREATE TABLE public._prisma_migrations (
  migration_name text NOT NULL, checksum text NOT NULL,
  started_at timestamptz NOT NULL, finished_at timestamptz,
  rolled_back_at timestamptz, applied_steps_count integer NOT NULL
);
SQL
query ci_backup_source -f /migration.sql
# Synthetic history is deliberately separate from the migration transaction.
# It is fixture metadata, never a production receipt.
query ci_backup_source -v checksum="$expected" <<'SQL'
INSERT INTO public._prisma_migrations VALUES
  ('20261026_roleplay_candidate_active_session_unique', :'checksum',
   '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z', NULL, 1);
SQL
snapshot() {
  query "$1" -Atc "SELECT jsonb_build_object(
    'rows', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM public.roleplay_sessions t),
    'history', (SELECT jsonb_agg(to_jsonb(h) ORDER BY migration_name) FROM public._prisma_migrations h),
    'index', pg_get_indexdef('public.roleplay_candidate_active_session_key'::regclass),
    'enum', (SELECT jsonb_agg(enumlabel ORDER BY enumsortorder) FROM pg_enum
      WHERE enumtypid = 'public.\"RoleplayStatus\"'::regtype)
  )::text"
}
before="$(snapshot ci_backup_source)"
[[ "$(query ci_backup_source -Atc 'SELECT count(*) FROM public.roleplay_sessions')" == 3 ]]
archive="$tmp/synthetic.dump"
pg_dump --format=custom --no-owner --no-acl --file="$archive" --dbname=ci_backup_source
[[ -s "$archive" ]]
sha256sum "$archive" > "$tmp/synthetic.sha256"
sha256sum --check --status "$tmp/synthetic.sha256"
pg_restore --list "$archive" >/dev/null
pg_restore --exit-on-error --single-transaction --no-owner --no-acl \
  --dbname=ci_backup_restored "$archive"
[[ "$(snapshot ci_backup_restored)" == "$before" ]]
[[ "$(snapshot ci_backup_source)" == "$before" ]]
# A matching name/row count alone is insufficient: exercise the actual
# restored partial unique index and verify legitimate terminal rows remain allowed.
query ci_backup_restored <<'SQL'
BEGIN;
DO $check$
BEGIN
  BEGIN
    INSERT INTO public.roleplay_sessions VALUES ('ci-conflict', 1, 'INVITED');
    RAISE EXCEPTION 'restored unique index failed to reject duplicate';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
  INSERT INTO public.roleplay_sessions VALUES ('ci-valid-terminal', 1, 'FAILED');
  INSERT INTO public.roleplay_sessions VALUES ('ci-valid-null', NULL, 'DRAFT');
END
$check$;
ROLLBACK;
SQL
[[ "$(snapshot ci_backup_restored)" == "$before" ]]
# A truncated archive must not be accepted, even if an operator bypasses
# the checksum comparison. The rejected target must remain empty.
head -c 8 "$archive" > "$tmp/truncated.dump"
[[ "$(sha256sum "$tmp/truncated.dump" | cut -d ' ' -f 1)" != "$(cut -d ' ' -f 1 "$tmp/synthetic.sha256")" ]]
if pg_restore --exit-on-error --single-transaction --no-owner --no-acl \
    --dbname=ci_backup_rejected "$tmp/truncated.dump" >/dev/null 2>&1; then
  echo 'Truncated archive unexpectedly restored.' >&2
  exit 1
fi
[[ "$(query ci_backup_rejected -Atc "SELECT to_regclass('public.roleplay_sessions') IS NULL AND to_regclass('public._prisma_migrations') IS NULL AND to_regtype('public.\"RoleplayStatus\"') IS NULL")" == t ]]
# A valid archive can also fail against an incompatible target. Verify the
# single-transaction restore preserves the pre-existing synthetic sentinel
# and leaves no partially restored history, type or index.
query ci_backup_rejected <<'SQL'
CREATE TABLE public.roleplay_sessions (id text PRIMARY KEY);
INSERT INTO public.roleplay_sessions VALUES ('ci-sentinel');
SQL
if pg_restore --exit-on-error --single-transaction --no-owner --no-acl \
    --dbname=ci_backup_rejected "$archive" >/dev/null 2>&1; then
  echo 'Incompatible restore target unexpectedly accepted.' >&2
  exit 1
fi
[[ "$(query ci_backup_rejected -Atc "SELECT id FROM public.roleplay_sessions")" == ci-sentinel ]]
[[ "$(query ci_backup_rejected -Atc "SELECT to_regclass('public._prisma_migrations') IS NULL AND to_regclass('public.roleplay_candidate_active_session_key') IS NULL AND to_regtype('public.\"RoleplayStatus\"') IS NULL")" == t ]]
[[ "$(snapshot ci_backup_source)" == "$before" ]]
echo 'Isolated PostgreSQL 16 restore verified: checksum, rows, history, index, enum, uniqueness, truncated archive rejection, atomic conflict failure and unchanged source.'
