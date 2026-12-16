#!/usr/bin/env bash
# Offline packaging only. Never connects to a database, Storage or a registry.
# Usage: package-encrypted-backup.sh SOURCE_DIR DEST_DIR GPG_HOME RECIPIENT_FINGERPRINT
# SOURCE_DIR must contain database.dump and storage.tar, both completed exports.
set -euo pipefail
umask 077
fail() { printf '%s\n' "Backup packaging failed: $1" >&2; exit 1; }
[[ $# == 4 ]] || fail 'expected source, destination, GPG home and recipient fingerprint'
source_dir=$1; dest_dir=$2; gpg_home=$3; fingerprint=$4
[[ $fingerprint =~ ^[0-9A-F]{40}$ ]] || fail 'expected canonical full OpenPGP fingerprint'
for tool in gpg tar sha256sum mktemp stat realpath; do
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
gpg "${gpg_args[@]}" --list-keys "$fingerprint" >/dev/null 2>&1 || fail 'recipient not present in local keyring'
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
  gpg "${gpg_args[@]}" --trust-model always --recipient "$fingerprint" --cipher-algo AES256 --encrypt --output "$bundle/backup.tar.gpg" 2>/dev/null; then
  fail 'archive or encryption failed'
fi
[[ -s $bundle/backup.tar.gpg ]] || fail 'encrypted output missing'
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
