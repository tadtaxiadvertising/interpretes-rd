#!/usr/bin/env bash
# Synthetic custody rehearsal only: no production keys, data or network.
set -euo pipefail
umask 077
work=$(mktemp -d)
custodian=$work/custodian
exporter=$work/exporter
wrong=$work/wrong
mkdir -m 700 "$custodian" "$exporter" "$wrong"
cleanup() {
  for home in "$custodian" "$exporter" "$wrong"; do
    gpgconf --homedir "$home" --kill gpg-agent >/dev/null 2>&1 || true
  done
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
g() {
  local home=$1; shift
  gpg --no-options --homedir "$home" --batch --no-tty \
    --no-auto-key-locate --auto-key-locate local --no-auto-key-retrieve "$@"
}
g "$custodian" --passphrase '' --quick-gen-key 'Synthetic Custodian <test@example.invalid>' rsa2048 encr 1d >/dev/null 2>&1
fingerprint=$(g "$custodian" --with-colons --list-keys | awk -F: '$1=="fpr" && !seen++ {print $10}')
[[ $fingerprint =~ ^[0-9A-F]{40}$ ]]
g "$custodian" --export "$fingerprint" | g "$exporter" --import >/dev/null 2>&1
[[ $(g "$exporter" --with-colons --list-keys | awk -F: '$1=="fpr" && !seen++ {print $10}') == "$fingerprint" ]]
[[ -z $(g "$exporter" --with-colons --list-secret-keys) ]]
head -c 32 /dev/urandom > "$work/challenge"
expected=$(sha256sum "$work/challenge" | cut -d ' ' -f 1)
g "$exporter" --trust-model always --recipient "$fingerprint" --cipher-algo AES256 \
  --encrypt --output "$work/challenge.gpg" "$work/challenge"
rm -- "$work/challenge"
if g "$exporter" --decrypt "$work/challenge.gpg" >/dev/null 2>&1; then
  echo 'Exporter unexpectedly decrypted challenge' >&2; exit 1
fi
if g "$wrong" --decrypt "$work/challenge.gpg" >/dev/null 2>&1; then
  echo 'Unrelated keyring unexpectedly decrypted challenge' >&2; exit 1
fi
actual=$(g "$custodian" --decrypt "$work/challenge.gpg" 2>/dev/null | sha256sum | cut -d ' ' -f 1)
[[ "$expected" == "$actual" ]]
printf '%s\n' 'PASS: public-only exporter, negative decryption checks, independent synthetic custodian recovery.'
