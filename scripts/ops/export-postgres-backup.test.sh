#!/usr/bin/env bash
# Test with local fake clients only. Never connects to a real database.
set -euo pipefail
umask 077
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
mkdir "$root/bin" "$root/dest"
printf '[fixture]\nhost=example.invalid\n' > "$root/service"
printf 'example.invalid:5432:fixture:fixture:synthetic\n' > "$root/pass"
cat > "$root/bin/pg_dump" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ -z ${PGPASSWORD+x} && -z ${PGHOST+x} && -z ${PGOPTIONS+x} ]]
[[ -f $PGSERVICEFILE && -f $PGPASSFILE ]]
[[ " $* " == *' sslmode=verify-full gssencmode=disable connect_timeout=10 options='* ]]
[[ " $* " == *'default_transaction_read_only=on'* && " $* " == *'--no-password'* ]]
for arg; do case "$arg" in --file=*) file=${arg#--file=};; esac; done
printf 'synthetic dump\n' > "$file"
if [[ -f $(dirname "$0")/oversize-dump ]]; then
  # Real kernel limit: a mock writer cannot finish a 4096-byte file.
  dd if=/dev/zero of="$file" bs=4096 count=1 status=none
fi
[[ ! -f $(dirname "$0")/fail-dump ]]
MOCK
cat > "$root/bin/pg_restore" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ $# == 2 && -s $2 && ( $1 == --list || $1 == --file=/dev/null ) ]]
[[ -z ${PGSERVICEFILE+x} && -z ${PGPASSFILE+x} ]]
[[ ! -f $(dirname "$0")/fail-restore ]]
MOCK
chmod 700 "$root/bin/pg_dump" "$root/bin/pg_restore"
export PATH="$root/bin:$PATH" PGHOST=forbidden.invalid PGPASSWORD=synthetic PGOPTIONS=ignored
run() { bash "$script_dir/export-postgres-backup.sh" "$root/dest" "$root/service" "$root/pass" "$1" "${3:-1024}" "$2"; }
reject() { if run "$@" >/dev/null 2>&1; then echo 'Unexpected export success' >&2; exit 1; fi; }
assert_empty() { [[ -z $(find "$root/dest" -mindepth 1 -print -quit) ]]; }
confirm=CONFIRMAR_EXPORTACION_LECTURA
reject fixture NO; assert_empty
for invalid in 0 01 -1 8589934593 99999999999999999999 abc; do
  reject fixture "$confirm" "$invalid"; assert_empty
done
# The previous five-argument interface must not silently export without a cap.
if bash "$script_dir/export-postgres-backup.sh" "$root/dest" "$root/service" "$root/pass" fixture "$confirm" >/dev/null 2>&1; then
  echo 'Unexpected unbounded export success' >&2; exit 1
fi
assert_empty
touch "$root/bin/oversize-dump"; reject fixture "$confirm" 1024; assert_empty; rm "$root/bin/oversize-dump"
reject 'fixture sslmode=disable' "$confirm"; assert_empty
chmod 644 "$root/pass"; reject fixture "$confirm"; assert_empty; chmod 600 "$root/pass"
touch "$root/bin/fail-dump"; reject fixture "$confirm"; assert_empty; rm "$root/bin/fail-dump"
touch "$root/bin/fail-restore"; reject fixture "$confirm"; assert_empty; rm "$root/bin/fail-restore"
ln -s "$root/pass" "$root/dest/database.dump"; reject fixture "$confirm"; [[ -L $root/dest/database.dump ]]; rm "$root/dest/database.dump"
run fixture "$confirm"
[[ $(cat "$root/dest/database.dump") == 'synthetic dump' && $(stat -c '%a' "$root/dest/database.dump") == 600 ]]
reject fixture "$confirm"
[[ $(cat "$root/dest/database.dump") == 'synthetic dump' ]]
[[ $(find "$root/dest" -mindepth 1 | wc -l) == 1 ]]
printf '%s\n' 'PASS: explicit byte budget, kernel size limit, confirmation, service validation, private files, failed dump, decode failure, symlink, publication and no overwrite'
