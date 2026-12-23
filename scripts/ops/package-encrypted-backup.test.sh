#!/usr/bin/env bash
# Synthetic, offline test. No production exports, credentials or network.
set -euo pipefail
umask 077
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(mktemp -d)
cleanup() {
  for home in "$root/gnupg" "$root/public"; do
    gpgconf --homedir "$home" --kill gpg-agent >/dev/null 2>&1 || true
  done
  rm -rf -- "$root"
}
trap cleanup EXIT
mkdir -m 700 "$root/source" "$root/dest" "$root/gnupg" "$root/public" "$root/decrypted"
export GNUPGHOME="$root/gnupg"
gpg --no-options --batch --passphrase '' --quick-gen-key 'Synthetic Backup Test <test@example.invalid>' rsa2048 encr 1d >/dev/null 2>&1
fpr=$(gpg --no-options --batch --with-colons --list-keys | awk -F: '$1=="fpr" && !seen {print $10; seen=1}')
gpg --no-options --batch --export "$fpr" | gpg --no-options --homedir "$root/public" --batch --import >/dev/null 2>&1
printf 'synthetic postgres export\n' > "$root/source/database.dump"
tar -cf "$root/source/storage.tar" --files-from /dev/null
package() {
  bash "$script_dir/package-encrypted-backup.sh" "$root/source" "$root/dest" "$root/public" "$1" "${2:-1048576}"
}
expect_failure() {
  if package "$@"; then echo 'Unexpected packaging success' >&2; exit 1; fi
}
# A secret-bearing exporter must fail before creating a package.
if bash "$script_dir/package-encrypted-backup.sh" "$root/source" "$root/dest" "$root/gnupg" "$fpr" 1048576; then
  echo 'Unexpected secret-bearing exporter success' >&2; exit 1
fi
[[ -z $(ls -A "$root/dest") ]]
# A signing-only key and expired encryption key must fail.
gpg --no-options --batch --passphrase '' --quick-gen-key 'Synthetic Signing <sign@example.invalid>' rsa2048 sign 1d >/dev/null 2>&1
sign_fpr=$(gpg --no-options --batch --with-colons --list-keys 'sign@example.invalid' | awk -F: '$1=="fpr" && !seen++ {print $10}')
gpg --no-options --batch --export "$sign_fpr" | gpg --no-options --homedir "$root/public" --batch --import >/dev/null 2>&1
expect_failure "$sign_fpr"
gpg --no-options --batch --faked-system-time 1600000000 --passphrase '' --quick-gen-key 'Synthetic Expired <expired@example.invalid>' rsa2048 encr 1d >/dev/null 2>&1
expired_fpr=$(gpg --no-options --batch --with-colons --list-keys 'expired@example.invalid' | awk -F: '$1=="fpr" && !seen++ {print $10}')
gpg --no-options --batch --export "$expired_fpr" | gpg --no-options --homedir "$root/public" --batch --import >/dev/null 2>&1
expect_failure "$expired_fpr"
[[ -z $(ls -A "$root/dest") ]]
# A missing or invalid budget must fail, before creating any package.
if bash "$script_dir/package-encrypted-backup.sh" "$root/source" "$root/dest" "$root/public" "$fpr"; then
  echo 'Unexpected unbounded packaging success' >&2; exit 1
fi
for invalid in 0 01 -1 8589934593 99999999999999999999 abc; do
  expect_failure "$fpr" "$invalid"
done
# Real GnuPG writes through the kernel limit; even the packet overhead
# exceeds this budget. Failure must remove the unfinished bundle.
expect_failure "$fpr" 128
[[ -z $(ls -A "$root/dest") ]]
bundle=$(package "$fpr")
[[ $(stat -c '%s' "$bundle/backup.tar.gpg") -le 1048576 ]]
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
printf '%s\n' 'PASS: explicit byte budget, kernel size limit, public-only roundtrip, secret/sign-only/expired/invalid recipients, unsafe permissions, missing input, corruption detection'
