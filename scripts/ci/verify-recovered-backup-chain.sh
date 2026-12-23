#!/usr/bin/env bash
# Fresh, network-none PostgreSQL 16 cluster; recovered synthetic dump only.
set -Eeuo pipefail
umask 077
[[ "${CI:-}" == true && "${CI_SYNTHETIC_CHAIN_RESTORE:-}" == true && "$(id -u)" == 0 ]] || exit 78
[[ -f /recovered.dump && ! -L /recovered.dump && "$(head -c 5 /recovered.dump)" == PGDMP ]] || exit 78
tmp=$(mktemp -d /tmp/ci-recovered.XXXXXXXX)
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
gosu postgres initdb -D "$tmp/data" --auth-local=trust --auth-host=reject --no-locale --encoding=UTF8 >/dev/null
gosu postgres pg_ctl -D "$tmp/data" -l "$tmp/server.log" \
  -o "-c listen_addresses='' -c unix_socket_directories=$tmp/socket -c unix_socket_permissions=0700" -w start >/dev/null
query() {
  env -i PATH="$PATH" HOME=/tmp PGHOST="$tmp/socket" PGPORT=5432 PGUSER=postgres \
    psql -X -q -v ON_ERROR_STOP=1 "$@"
}
[[ "$(query -d postgres -Atc "SELECT inet_server_addr() IS NULL AND current_setting('listen_addresses') = '' AND current_setting('server_version_num')::int/10000=16")" == t ]]
query -d postgres -c 'CREATE ROLE ci_backup_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS'
query -d postgres -c 'CREATE DATABASE ci_chain_restored TEMPLATE template0'
env -i PATH="$PATH" HOME=/tmp PGHOST="$tmp/socket" PGPORT=5432 PGUSER=postgres \
  pg_restore --exit-on-error --single-transaction --dbname=ci_chain_restored /recovered.dump
[[ "$(query -d ci_chain_restored -Atc "SELECT jsonb_agg(to_jsonb(r) ORDER BY id) = '[{\"id\":1,\"payload\":\"synthetic alpha\"},{\"id\":2,\"payload\":\"synthetic beta\"}]'::jsonb FROM ci_fixture.records r")" == t ]]
[[ "$(query -d ci_chain_restored -Atc "SELECT pg_get_userbyid(relowner)='postgres' FROM pg_class WHERE oid='ci_fixture.records'::regclass")" == t ]]
[[ "$(query -d ci_chain_restored -Atc "SELECT has_table_privilege('ci_backup_reader','ci_fixture.records','SELECT') AND NOT has_table_privilege('ci_backup_reader','ci_fixture.records','INSERT,UPDATE,DELETE,TRUNCATE')")" == t ]]
[[ "$(query -d ci_chain_restored -Atc "SELECT count(*)=2 FROM pg_constraint WHERE conrelid='ci_fixture.records'::regclass AND contype IN ('p','c')")" == t ]]
query -d ci_chain_restored <<'SQL'
BEGIN;
DO $check$
BEGIN
  BEGIN
    INSERT INTO ci_fixture.records VALUES (1,'duplicate');
    RAISE EXCEPTION 'restored primary key missing';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ci_fixture.records VALUES (3,'');
    RAISE EXCEPTION 'restored check constraint missing';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END
$check$;
ROLLBACK;
SQL
[[ "$(query -d ci_chain_restored -Atc 'SELECT count(*) FROM ci_fixture.records')" == 2 ]]
printf '%s\n' 'PASS: recovered ciphertext yielded a real PostgreSQL dump restored in a fresh isolated cluster; rows, ownership, ACL and constraints verified.'
