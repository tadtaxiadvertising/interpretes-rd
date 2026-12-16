#!/usr/bin/env bash
# Explicit, operator-run logical export. Never restores or uploads anything.
# Usage: export-postgres-backup.sh DEST_DIR SERVICE_FILE PASS_FILE SERVICE MAX_DUMP_BYTES CONFIRMAR_EXPORTACION_LECTURA
set -euo pipefail
umask 077
fail() { printf '%s\n' "PostgreSQL export failed: $1" >&2; exit 1; }
[[ $# == 6 && ${6:-} == CONFIRMAR_EXPORTACION_LECTURA ]] || fail 'explicit read-only export confirmation required'
dest=$1; service_file=$2; pass_file=$3; service=$4; max_bytes=$5
# Linux RLIMIT_FSIZE is a hard per-file ceiling, inherited by descendants.
# Canonical bounded decimal avoids shell arithmetic overflow and octal input.
[[ $max_bytes =~ ^[1-9][0-9]{0,9}$ ]] && (( max_bytes <= 8589934592 )) || fail 'invalid dump byte budget'
[[ $service =~ ^[a-zA-Z0-9_-]{1,64}$ ]] || fail 'invalid service name'
for tool in pg_dump pg_restore stat realpath mktemp timeout ln prlimit; do
  command -v "$tool" >/dev/null || fail 'required local utility unavailable'
done
private_path() {
  local p=$1 mode
  [[ ! -L $p && $(stat -c '%u' -- "$p") == "$EUID" ]] || return 1
  mode=$(stat -c '%a' -- "$p")
  (( (8#$mode & 077) == 0 ))
}
[[ -d $dest ]] && private_path "$dest" || fail 'destination must be a private owned directory'
for file in "$service_file" "$pass_file"; do
  [[ -f $file && -s $file ]] && private_path "$file" || fail 'connection files must be private owned regular files'
done
dest=$(realpath -- "$dest")
service_file=$(realpath -- "$service_file")
pass_file=$(realpath -- "$pass_file")
[[ ! -e $dest/database.dump && ! -L $dest/database.dump ]] || fail 'destination already exists'
# Use a trusted, reviewed service file and a dedicated export role. Explicit
# conninfo overrides the service's TLS mode, timeout and session options.
# Clear inherited PG* variables and never include passwords in command arguments.
conn="service=$service sslmode=verify-full gssencmode=disable connect_timeout=10 options='-c default_transaction_read_only=on'"
work=$(mktemp -d -- "$dest/.postgres-export-XXXXXXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
archive=$work/database.dump
if ! env -i PATH="$PATH" HOME="$HOME" PGSERVICEFILE="$service_file" PGPASSFILE="$pass_file" \
  prlimit --fsize="$max_bytes:$max_bytes" -- timeout --kill-after=10s 15m pg_dump --no-password --format=custom --lock-wait-timeout=10s \
  --dbname="$conn" --file="$archive" >/dev/null 2>&1; then
  fail 'dump failed; consult private operator diagnostics'
fi
[[ -f $archive && ! -L $archive && -s $archive ]] && private_path "$archive" || fail 'invalid archive'
[[ $(stat -c '%s' -- "$archive") -le $max_bytes ]] || fail 'archive exceeds declared budget'
# Decode the archive without connecting to any database. This is not a restore test.
if ! env -i PATH="$PATH" HOME="$HOME" timeout --kill-after=10s 15m pg_restore --list "$archive" >/dev/null 2>&1 ||
   ! env -i PATH="$PATH" HOME="$HOME" timeout --kill-after=10s 15m pg_restore --file=/dev/null "$archive" >/dev/null 2>&1; then
  fail 'archive could not be decoded'
fi
# Same-filesystem hard link publishes the completed file without replacing an
# existing file or symlink, even if another invocation won the race.
ln -T -- "$archive" "$dest/database.dump" || fail 'could not publish completed export'
printf '%s\n' "$dest/database.dump"
