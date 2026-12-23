#!/usr/bin/env bash
# Offline packaging only. Never connects to a database, Storage or a registry.
# Usage: package-encrypted-backup.sh SOURCE_DIR DEST_DIR GPG_HOME RECIPIENT_FINGERPRINT MAX_PACKAGE_BYTES
# SOURCE_DIR must contain database.dump and storage.tar, both completed exports.
set -euo pipefail
umask 077
fail() { printf '%s\n' "Backup packaging failed: $1" >&2; exit 1; }
[[ $# == 5 ]] || fail 'expected source, destination, GPG home, recipient fingerprint and byte budget'
source_dir=$1; dest_dir=$2; gpg_home=$3; fingerprint=$4; max_bytes=$5
# Match the copier's absolute maximum and reject noncanonical integers.
[[ $max_bytes =~ ^[1-9][0-9]{0,9}$ ]] && (( max_bytes <= 8589934592 )) || fail 'invalid encrypted package byte budget'
[[ $fingerprint =~ ^[0-9A-F]{40}$ ]] || fail 'expected canonical full OpenPGP fingerprint'
for tool in gpg tar sha256sum mktemp stat realpath awk prlimit timeout; do
  command -v "$tool" >/dev/null || fail 'required local utility unavailable'
done
for dir in "$source_dir" "$dest_dir" "$gpg_home"; do
  [[ -d $dir && ! -L $dir ]] || fail 'expected existing non-symlink directories'
  [[ $(stat -c '%u' -- "$dir") == "$EUID" ]] || fail 'directory must be owned by current operator'
  mode=$(stat -c '%a' -- "$dir")
  (( (8#$mode & 077) == 0 )) || fail 'directories must not permit group or other access'
done
source_dir=$(realpath -- "$source_dir")
dest_dir=$(realpath -- "$dest_dir")
gpg_home=$(realpath -- "$gpg_home")
[[ $source_dir != "$dest_dir" && $source_dir != "$gpg_home" && $dest_dir != "$gpg_home" ]] || fail 'directories must be distinct'
for file in database.dump storage.tar; do
  [[ -f $source_dir/$file && ! -L $source_dir/$file && -s $source_dir/$file ]] || fail 'required export missing or invalid'
  [[ $(stat -c '%u' -- "$source_dir/$file") == "$EUID" ]] || fail 'export must be owned by current operator'
  mode=$(stat -c '%a' -- "$source_dir/$file")
  (( (8#$mode & 077) == 0 )) || fail 'exports must not permit group or other access'
done
# The recipient fingerprint must be independently verified by the operator.
# No key discovery, import, network key lookup or passphrase is performed.
gpg_args=(--no-options --homedir "$gpg_home" --batch --no-tty --no-auto-key-locate --auto-key-locate local --no-auto-key-retrieve)
# A dedicated exporter must not have any secret keys (including stubs).
secret_records=$(gpg "${gpg_args[@]}" --with-colons --list-secret-keys 2>/dev/null) || fail 'cannot inspect secret key inventory'
[[ -z $secret_records ]] || fail 'exporter keyring must contain public keys only'
# Require exactly the approved primary fingerprint, a currently usable key
# and aggregate encryption capability. GnuPG still checks the actual
# encryption key/subkey during encryption. The trusted keyring must not
# be modified concurrently. This does not authenticate the fingerprint.
public_records=$(gpg "${gpg_args[@]}" --with-colons --fixed-list-mode --list-keys "$fingerprint" 2>/dev/null) || fail 'recipient not present in local keyring'
if ! printf '%s\n' "$public_records" | awk -F: -v expected="$fingerprint" '
  $1 == "pub" {
    pubs++
    if ($2 ~ /[redi]/ || $12 !~ /E/ || $12 ~ /D/) bad=1
    awaiting=1
  }
  $1 == "fpr" && awaiting {
    primary++
    if ($10 != expected) bad=1
    awaiting=0
  }
  END { exit !(pubs == 1 && primary == 1 && !bad && !awaiting) }
'; then
  fail 'recipient must be an exact usable encryption-capable primary key'
fi
bundle=$(mktemp -d -- "$dest_dir/backup-XXXXXXXXXXXX")
complete=false
cleanup() { if [[ $complete != true ]]; then rm -rf -- "$bundle"; fi; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Stream directly into encryption: never create a combined plaintext archive.
# The input directory is a trusted, private, quiescent workspace; do not run
# concurrently with an exporter or another process that can replace the files.
if ! tar --format=pax -C "$source_dir" -cf - -- database.dump storage.tar 2>/dev/null |
  prlimit --fsize="$max_bytes:$max_bytes" -- timeout --kill-after=10s 15m \
    gpg "${gpg_args[@]}" --trust-model always --recipient "$fingerprint" --cipher-algo AES256 --encrypt --output "$bundle/backup.tar.gpg" 2>/dev/null; then
  fail 'archive or encryption failed'
fi
[[ -f $bundle/backup.tar.gpg && ! -L $bundle/backup.tar.gpg && -s $bundle/backup.tar.gpg ]] || fail 'encrypted output missing or invalid'
[[ $(stat -c '%s' -- "$bundle/backup.tar.gpg") -le $max_bytes ]] || fail 'encrypted output exceeds declared budget'
(
  cd -- "$bundle"
  sha256sum -- backup.tar.gpg > SHA256SUMS
  sha256sum --check --strict SHA256SUMS >/dev/null
) || fail 'integrity check failed'
# Consumers must ignore directories without COMPLETE (e.g. interrupted runs).
# The checksum detects accidental damage, not malicious replacement of both files.
printf '%s\n' 'encrypted-backup-v1' > "$bundle/COMPLETE"
complete=true
printf '%s\n' "$bundle"
