#!/usr/bin/env bash
# Reject local modifications, including ignored files, without logging names.
# Intended for a fresh GitHub-hosted release checkout.
set -euo pipefail

deny() {
  printf '::error::Off-host checkout blocked (%s).\n' "$1" >&2
  exit 78
}

expected="${1:-}"
[[ "$expected" =~ ^[0-9a-fA-F]{40}$ ]] || deny INVALID_SHA
root="$(git rev-parse --show-toplevel 2>/dev/null)" || deny GIT_UNAVAILABLE
physical_root="$(cd -- "$root" 2>/dev/null && pwd -P)" || deny GIT_UNAVAILABLE
[[ "$(pwd -P)" == "$physical_root" ]] || deny NOT_REPOSITORY_ROOT
actual="$(git rev-parse HEAD 2>/dev/null)" || deny GIT_UNAVAILABLE
[[ "$actual" == "${expected,,}" ]] || deny SHA_MISMATCH

# Include ignored paths, untracked paths, staged/unstaged changes and submodules.
# Store status only for the boolean check; never echo filenames or git errors.
status="$(git status --porcelain=v1 --untracked-files=all --ignored=matching --ignore-submodules=none 2>/dev/null)" || deny STATUS_UNAVAILABLE
[[ -z "$status" ]] || deny DIRTY_CHECKOUT
printf 'Off-host checkout verified clean at approved revision.\n'
