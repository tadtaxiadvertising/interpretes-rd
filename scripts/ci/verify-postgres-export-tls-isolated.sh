#!/usr/bin/env bash
# Synthetic PostgreSQL TLS export/restore. Only in a fresh network-none CI container.
set -Eeuo pipefail
umask 077
preflight_fail() { printf 'TLS rehearsal preflight: %s\n' "$1" >&2; exit 78; }
[[ "${CI:-}" == true && "${CI_ISOLATED_EXPORT_TLS:-}" == true && "$(id -u)" == 0 ]] || preflight_fail 'expected CI container context'
[[ -f /export-postgres-backup.sh && ! -L /export-postgres-backup.sh ]] || preflight_fail 'exporter mount missing'
for tool in gosu initdb pg_ctl pg_dump pg_restore psql openssl prlimit timeout getent awk sort; do
  command -v "$tool" >/dev/null || preflight_fail "missing utility: $tool"
done
# getent ahostsv4 uses AI_ADDRCONFIG, which may reject a loopback-only
# network namespace. Check the exact /etc/hosts mapping and NSS hosts
# lookup instead, for two explicitly mapped synthetic names.
host=db.aaaaaaaaaaaaaaaaaaaa.supabase.co
wrong_host=wrong-host.example.invalid
for name in "$host" "$wrong_host"; do
  [[ "$(awk -v name="$name" '{for(i=2;i<=NF;i++) if($i==name) print $1}' /etc/hosts | sort -u)" == 127.0.0.1 ]] ||
    preflight_fail 'synthetic loopback mapping missing or ambiguous'
  [[ "$(getent hosts "$name" | awk '{print $1}' | sort -u)" == 127.0.0.1 ]] ||
    preflight_fail 'synthetic hostname lookup failed'
done
printf '%s\n' 'TLS rehearsal: preflight passed.' 
trap 'printf "TLS rehearsal failed at line %s (exit %s).\n" "$LINENO" "$?" >&2' ERR
tmp=$(mktemp -d /tmp/ci-pg-tls.XXXXXXXX)
server=$tmp/server
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -f "$server/data/postmaster.pid" ]]; then
    gosu postgres pg_ctl -D "$server/data" -m fast -w stop >/dev/null 2>&1 || status=1
  fi
  rm -rf -- "$tmp" || status=1
  exit "$status"
}
trap cleanup EXIT
# Only traversal for the synthetic postgres OS account; sensitive files are
# inside distinct private subdirectories. No host volumes are written.
chmod 711 "$tmp"
mkdir -m 700 "$server" "$server/socket" "$tmp/keys" "$tmp/home" "$tmp/export" "$tmp/rejected"
if [[ "${CI_SYNTHETIC_REVIEWED_PG:-}" == true ]]; then
  [[ $# == 8 && $1 == /bin/bash && $2 == */scripts/ops/export-postgres-backup.sh &&
     $6 == backup && $7 == 1048576 && $8 == CONFIRMAR_EXPORTACION_LECTURA ]] || exit 78
  [[ -f "$2" && -d "$3" && -f "$4" && -f "$5" && -z "$(find "$3" -mindepth 1 -print -quit)" ]] || exit 78
  [[ "${HANDOFF_UID:-}" =~ ^[1-9][0-9]{0,9}$ && "${HANDOFF_GID:-}" =~ ^[1-9][0-9]{0,9}$ ]] || exit 78
  # The reviewed files belong to the runner UID, not container root.
  # Keep their modes and ownership unchanged. Only the private fixture HOME
  # is prepared for the unprivileged exporter process.
  mkdir -m 700 "$tmp/reviewed-home"
  chown "$HANDOFF_UID:$HANDOFF_GID" "$tmp/reviewed-home"
  reviewed_export() {
    gosu "$HANDOFF_UID:$HANDOFF_GID" env -i PATH="$PATH" HOME="$tmp/reviewed-home" "$@"
  }
  [[ "$(reviewed_export id -u)" == "$HANDOFF_UID" &&
     "$(reviewed_export id -g)" == "$HANDOFF_GID" ]] || preflight_fail 'reviewed exporter identity mismatch'
  [[ "$(stat -c '%u:%g:%a' "$3")" == "$HANDOFF_UID:$HANDOFF_GID:700" ]] ||
    preflight_fail 'reviewed workspace ownership or mode mismatch'
  for input in "$4" "$5" "$(dirname "$4")/ca.pem"; do
    [[ "$(stat -c '%u:%a' "$input")" == "$HANDOFF_UID:600" ]] ||
      preflight_fail 'reviewed input ownership or mode mismatch'
    reviewed_export test -r "$input" || preflight_fail 'reviewed input inaccessible'
  done
  reviewed_export test -r "$2" || preflight_fail 'reviewed script inaccessible'
  reviewed_export test -w "$3" || preflight_fail 'reviewed workspace inaccessible'
  printf '%s\n' 'TLS rehearsal: reviewed exporter UID/GID and private inputs verified.'
  cp -- "$(dirname "$4")/ca.pem" "$tmp/keys/ca.pem"
  cp -- "$(dirname "$4")/ca.key" "$tmp/keys/ca.key"
else
  openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 \
    -subj '/CN=Synthetic Export CA' \
    -addext 'basicConstraints=critical,CA:TRUE' \
    -addext 'keyUsage=critical,keyCertSign,cRLSign' \
    -keyout "$tmp/keys/ca.key" -out "$tmp/keys/ca.pem" >/dev/null 2>&1
fi
openssl req -newkey rsa:2048 -nodes -sha256 -subj "/CN=$host" \
  -keyout "$server/server.key" -out "$tmp/keys/server.csr" >/dev/null 2>&1
printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s\n' "$host" > "$tmp/keys/extensions"
openssl x509 -req -in "$tmp/keys/server.csr" -CA "$tmp/keys/ca.pem" \
  -CAkey "$tmp/keys/ca.key" -CAcreateserial -days 1 -sha256 \
  -extfile "$tmp/keys/extensions" -out "$server/server.crt" >/dev/null 2>&1
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 \
  -subj '/CN=Unrelated Synthetic CA' -addext 'basicConstraints=critical,CA:TRUE' \
  -keyout "$tmp/keys/wrong.key" -out "$tmp/keys/wrong.pem" >/dev/null 2>&1
chmod 600 "$server/server.key"
chown -R postgres:postgres "$server"
printf '%s\n' 'TLS rehearsal: synthetic certificates generated.'
gosu postgres initdb -D "$server/data" --auth-local=trust --auth-host=reject \
  --no-locale --encoding=UTF8 >/dev/null
# The only TCP client allowed is the synthetic reader over TLS. Administrative
# setup and restoration use the private Unix socket within this container.
cat > "$server/data/pg_hba.conf" <<'HBA'
local all postgres trust
hostssl postgres ci_backup_reader 127.0.0.1/32 scram-sha-256
hostnossl all all 127.0.0.1/32 reject
host all all 0.0.0.0/0 reject
host all all ::0/0 reject
HBA
gosu postgres pg_ctl -D "$server/data" -l "$server/server.log" \
  -o "-c listen_addresses=127.0.0.1 -c port=5432 -c unix_socket_directories=$server/socket -c unix_socket_permissions=0700 -c ssl=on -c ssl_cert_file=$server/server.crt -c ssl_key_file=$server/server.key" \
  -w start >/dev/null
printf '%s\n' 'TLS rehearsal: disposable server started.'
admin() {
  env -i PATH="$PATH" HOME="$tmp/home" PGHOST="$server/socket" PGPORT=5432 PGUSER=postgres \
    psql -X -q -v ON_ERROR_STOP=1 "$@"
}
[[ "$(admin -d postgres -Atc "SELECT current_setting('server_version_num')::int/10000 = 16 AND current_setting('ssl') = 'on' AND current_setting('listen_addresses') = '127.0.0.1'")" == t ]]
admin -d postgres <<'SQL'
CREATE ROLE ci_backup_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD 'synthetic-tls-only';
ALTER ROLE ci_backup_reader SET default_transaction_read_only=on;
CREATE SCHEMA ci_fixture;
CREATE TABLE ci_fixture.records(id integer PRIMARY KEY, payload text NOT NULL CHECK (length(payload)>0));
INSERT INTO ci_fixture.records VALUES (1,'synthetic alpha'),(2,'synthetic beta');
GRANT CONNECT ON DATABASE postgres TO ci_backup_reader;
GRANT USAGE ON SCHEMA ci_fixture TO ci_backup_reader;
GRANT SELECT ON ci_fixture.records TO ci_backup_reader;
SQL
admin -d postgres -c 'CREATE DATABASE ci_tls_restored TEMPLATE template0'
profile() {
  local file=$1 hostname=$2 ca=$3
  printf '[backup]\nhost=%s\nport=5432\ndbname=postgres\nuser=ci_backup_reader\nsslmode=verify-full\nsslrootcert=%s\n' \
    "$hostname" "$ca" > "$file"
}
profile "$tmp/keys/service" "$host" "$tmp/keys/ca.pem"
profile "$tmp/keys/wrong-ca" "$host" "$tmp/keys/wrong.pem"
profile "$tmp/keys/wrong-host" "$wrong_host" "$tmp/keys/ca.pem"
# Synthetic credential is confined to the fresh container; never pass a real
# password in a command or use production service files.
printf '*:5432:postgres:ci_backup_reader:synthetic-tls-only\n' > "$tmp/keys/pass"
reader() {
  local file=$1; shift
  env -i PATH="$PATH" HOME="$tmp/home" PGSERVICEFILE="$file" PGPASSFILE="$tmp/keys/pass" LC_ALL=C \
    psql -X -w -q -v ON_ERROR_STOP=1 \
    "service=backup sslmode=verify-full gssencmode=disable connect_timeout=10 options='-c default_transaction_read_only=on'" "$@"
}
[[ "$(reader "$tmp/keys/service" -Atc "SELECT ssl AND current_setting('transaction_read_only')='on' AND current_user='ci_backup_reader' FROM pg_stat_ssl WHERE pid=pg_backend_pid()")" == t ]]
[[ "$(reader "$tmp/keys/service" -Atc "SELECT has_table_privilege(current_user,'ci_fixture.records','SELECT') AND NOT has_table_privilege(current_user,'ci_fixture.records','INSERT,UPDATE,DELETE,TRUNCATE')")" == t ]]
# Confirm server-side read-only session, then separately confirm the reader
# has no write privileges even when it changes its session setting.
if reader "$tmp/keys/service" -c "INSERT INTO ci_fixture.records VALUES (3,'forbidden')" >"$tmp/keys/error" 2>&1; then exit 1; fi
grep -Fq 'read-only transaction' "$tmp/keys/error"
if reader "$tmp/keys/service" -c 'SET default_transaction_read_only=off' -c "INSERT INTO ci_fixture.records VALUES (3,'forbidden')" >"$tmp/keys/error" 2>&1; then exit 1; fi
grep -Fq 'permission denied' "$tmp/keys/error"
printf '%s\n' 'TLS rehearsal: reader session and write restrictions verified.'
export_dump() {
  env -i PATH="$PATH" HOME="$tmp/home" \
    bash /export-postgres-backup.sh "$1" "$2" "$tmp/keys/pass" backup "$3" CONFIRMAR_EXPORTACION_LECTURA
}
empty_rejected() { [[ -z "$(find "$tmp/rejected" -mindepth 1 -print -quit)" ]]; }
# Negative TLS checks use libpq diagnostics to disambiguate from password or
# connection failure, then the real exporter must also fail without publication.
if reader "$tmp/keys/wrong-ca" -Atc 'SELECT 1' >"$tmp/keys/error" 2>&1; then exit 1; fi
grep -Fq 'certificate verify failed' "$tmp/keys/error"
if export_dump "$tmp/rejected" "$tmp/keys/wrong-ca" 1048576 >/dev/null 2>&1; then exit 1; fi
empty_rejected
if reader "$tmp/keys/wrong-host" -Atc 'SELECT 1' >"$tmp/keys/error" 2>&1; then exit 1; fi
grep -Fq 'does not match host name' "$tmp/keys/error"
if export_dump "$tmp/rejected" "$tmp/keys/wrong-host" 1048576 >/dev/null 2>&1; then exit 1; fi
empty_rejected
if export_dump "$tmp/rejected" "$tmp/keys/service" 128 >/dev/null 2>&1; then exit 1; fi
empty_rejected
if [[ "${CI_SYNTHETIC_REVIEWED_PG:-}" == true ]]; then
  # Forward the exact reviewed command and absolute input/destination paths.
  reviewed_export "$@" >/dev/null
  archive="$3/database.dump"
  [[ "$(stat -c '%u:%g:%a' "$archive")" == "$HANDOFF_UID:$HANDOFF_GID:600" ]]
else
  export_dump "$tmp/export" "$tmp/keys/service" 1048576 >/dev/null
  archive="$tmp/export/database.dump"
fi
[[ -s "$archive" && "$(stat -c '%a' "$archive")" == 600 && "$(stat -c '%s' "$archive")" -le 1048576 ]]
digest=$(sha256sum "$archive" | cut -d ' ' -f 1)
if [[ "${CI_SYNTHETIC_REVIEWED_PG:-}" == true ]]; then
  # This invocation is a negative no-overwrite fixture, not a second guard call.
  if reviewed_export "$@" >"$tmp/keys/reviewed-error" 2>&1; then exit 1; fi
  grep -Fxq 'PostgreSQL export failed: destination already exists' "$tmp/keys/reviewed-error"
else
  if export_dump "$tmp/export" "$tmp/keys/service" 1048576 >/dev/null 2>&1; then exit 1; fi
fi
[[ "$(sha256sum "$archive" | cut -d ' ' -f 1)" == "$digest" ]]
env -i PATH="$PATH" HOME="$tmp/home" PGHOST="$server/socket" PGPORT=5432 PGUSER=postgres \
  pg_restore --exit-on-error --single-transaction --dbname=ci_tls_restored "$archive"
snapshot() {
  admin -d "$1" -Atc "SELECT jsonb_build_object(
    'rows',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM ci_fixture.records r),
    'owner',(SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid='ci_fixture.records'::regclass),
    'constraints',(SELECT jsonb_agg(pg_get_constraintdef(oid) ORDER BY conname) FROM pg_constraint WHERE conrelid='ci_fixture.records'::regclass),
    'reader_select',has_table_privilege('ci_backup_reader','ci_fixture.records','SELECT'),
    'reader_write',has_table_privilege('ci_backup_reader','ci_fixture.records','INSERT,UPDATE,DELETE,TRUNCATE'))::text"
}
[[ "$(snapshot postgres)" == "$(snapshot ci_tls_restored)" ]]
[[ "$(admin -d postgres -Atc 'SELECT count(*) FROM ci_fixture.records')" == 2 ]]
[[ "$(admin -d ci_tls_restored -Atc 'SELECT count(*) FROM ci_fixture.records')" == 2 ]]
# Optional synthetic handoff to the full-chain CI step. Only the verified
# dump, never server data, credentials or CA keys, leaves the container.
if [[ "${CI_SYNTHETIC_HANDOFF:-}" == true ]]; then
  [[ -d /synthetic-handoff && ! -L /synthetic-handoff ]] || exit 78
  [[ "${HANDOFF_UID:-}" =~ ^[1-9][0-9]{0,9}$ && "${HANDOFF_GID:-}" =~ ^[1-9][0-9]{0,9}$ ]] || exit 78
  [[ -z "$(find /synthetic-handoff -mindepth 1 -print -quit)" ]] || exit 78
  install -m 600 -o "$HANDOFF_UID" -g "$HANDOFF_GID" -- "$archive" /synthetic-handoff/database.dump
  [[ "$(sha256sum /synthetic-handoff/database.dump | cut -d ' ' -f 1)" == "$digest" ]]
fi
printf '%s\n' 'PASS: isolated PostgreSQL 16 TLS verify-full, reader permissions, wrong CA/host rejection, byte cap, no overwrite, real dump and transactional restore with rows, owner, constraints and ACL comparison.'
