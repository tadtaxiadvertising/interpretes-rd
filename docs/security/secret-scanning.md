# Secret scanning

This repository uses Gitleaks `v8.30.1` with the versioned `.gitleaks.toml` rules. The default Gitleaks rules stay enabled. A targeted rule also recognizes Supabase `sb_secret_` API keys. There are no path-wide or file-type allowlists. One rule-scoped exception identifies the exact unusable placeholder briefly committed in `.env.example` during migration. Its match, path, and commit must all agree. It does not apply to any actual secret or historical JWT finding.

Two separately reviewed historical findings are listed by exact fingerprint in `.gitleaksignore`. GitHub Actions run 53069737114, job 164334185080, reported `generic-api-key` at line 15 of commit `68ba07d267e53e1a138aa1b8eb279c9819cafcc4` and line 145 of commit `2334e6b49097ae0fba05d9531d28bed2c41ef1c5`, both in `src/lib/isolated-quick-log-writer.test.ts`. Review of the original lines and their call sites established that these are synthetic request UUIDs (`key` and `otherKey`) for the isolated idempotency adapter, not authentication credentials. The exception matches the exact historical commit, path, rule and line; it does not disable the rule or ignore the file. The self-test checks the exact two fingerprints and verifies that a new commit with the same synthetic UUID at the same path and line still fails the scan. No real historical credential findings are waived.

## Install Gitleaks

Install the pinned Go module with:

```sh
go install github.com/zricethezav/gitleaks/v8@v8.30.1
```

Verify the installed binary version in build metadata:

```sh
go version -m "$(command -v gitleaks)"
```

On PowerShell, use `go version -m "$env:USERPROFILE\go\bin\gitleaks.exe"`.

## Local commands

Scan newly added staged lines before a commit. Removed historical placeholders do not block cleanup:

```sh
npm run security:scan-staged
```

Scan a commit range without printing detected values:

```sh
npm run security:scan-range -- origin/main..HEAD
```

Run synthetic detection and redaction tests:

```sh
npm run security:scan-self-test
```

The commands fail closed if Gitleaks is missing. Finding output is redacted by Gitleaks and passed through with 100 percent redaction. Range scans also emit validated rule, file, commit and line metadata on failure. The temporary JSON report is removed and never uploaded or printed; failure to obtain metadata never clears a failing scan.

## Install the pre-commit hook

From the repository root, run:

```sh
npm run security:install-hook
```

The installer sets the local Git `core.hooksPath` to `.githooks`. The hook calls the staged scanner through Node.js and works with Git for Windows and POSIX Git shells. It refuses to replace a different configured hooks path. Installing a hook is a local choice and is not performed by CI.

## CI behavior

`.github/workflows/secret-scan.yml` installs the pinned Gitleaks module, verifies its Go build metadata, runs synthetic tests, then scans only commits introduced by the push or pull request. `contents: read` is the only GitHub permission. It does not read repository secrets, contact Supabase, or run deployment operations.

The commit-range scan intentionally does not rescan old history on every change. Historical exposures remain documented in the private incident report and still require credential revocation. No exclusions are used to suppress those records or to skip whole test files, `.env` files, JWTs, or configuration files. New findings fail CI.

## GitHub platform controls

Repository-level Secret Scanning and Push Protection require GitHub security settings access. The available integration did not return `security_and_analysis`, so this document does not claim either control is enabled. A repository owner must inspect **Settings → Code security and analysis** and enable Secret Scanning and Push Protection if the plan permits them.
