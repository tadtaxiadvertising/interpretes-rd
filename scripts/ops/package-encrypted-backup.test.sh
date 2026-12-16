#!/usr/bin/env bash
# Synthetic, offline test. No production exports, credentials or network.
set -euo pipefail
umask 077
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(mktemp -d)
cleanup() {
  gpgconf --homedir "$root/gnupg" --kill gpg-agent >/dev/null 2>&1 || true
  rm -rf -- "$root"
}
trap cleanup EXIT
mkdir -m 700 "$root/source" "$root/dest" "$root/gnupg" "$root/decrypted"
export GNUPGHOME="$root/gnupg"
gpg --no-options --batch --passphrase '' --quick-gen-key 'Synthetic Backup Test <test@example.invalid>' rsa2048 encr 1d >/dev/null 2>&1
fpr=$(gpg --no-options --batch --with-colons --list-keys | awk -F: '$1=="fpr" && !seen {print $10; seen=1}')
printf 'synthetic postgres export\n' > "$root/source/database.dump"
tar -cf "$root/source/storage.tar" --files-from /dev/null
package() {
  bash "$script_dir/package-encrypted-backup.sh" "$root/source" "$root/dest" "$root/gnupg" "$1"
}
expect_failure() {
  if package "$1"; then echo 'Unexpected packaging success' >&2; exit 1; fi
}
bundle=$(package "$fpr")
(cd "$bundle"; sha256sum -c SHA256SUMS; test -f COMPLETE)
gpg --no-options --batch --decrypt "$bundle/backup.tar.gpg" 2>/dev/null | tar -x -C "$root/decrypted"
cmp "$root/source/database.dump" "$root/decrypted/database.dump"
cmp "$root/source/storage.tar" "$root/decrypted/storage.tar"
expect_failure 0000000000000000000000000000000000000000
chmod 644 "$root/source/database.dump"
expect_failure "$fpr"
chmod 600 "$root/source/database.dump"
rm "$root/source/storage.tar"
expect_failure "$fpr"
printf x >> "$bundle/backup.tar.gpg"
if (cd "$bundle"; sha256sum -c SHA256SUMS >/dev/null 2>&1); then
  echo 'Unexpected integrity success' >&2; exit 1
fi
printf '%s\n' 'PASS: roundtrip, invalid recipient, unsafe permissions, missing input, corruption detection'
