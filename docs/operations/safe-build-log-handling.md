# Safe handling of deployment logs

Treat original deployment logs as restricted even if a summary detects no credential markers. Docker build arguments can be printed by the external orchestrator before a Dockerfile or application-level redactor can intervene. The offline summary below is not a redactor for the original log, a secret scanner, a health check, or a release approval.

## Safe diagnostic handoff

Run locally from a trusted checkout, with Node.js 22 or later, using stdin:

```sh
node scripts/ci/summarize-build-log.mjs < restricted-build.log
node --test scripts/ci/summarize-build-log.test.mjs
```

Only a fixed schema of boolean indicators is emitted. It never emits raw lines, paths, commit IDs, credential names matched from input, or arbitrary error text. Missing indicators do not establish safety. Do not upload the original log to a public issue, commit, artifact, or chat. Do not use shell tracing; restrict file permissions and access to the original according to the incident retention policy.

## Credential exposure response

- Restrict access to affected logs, review deployment and provider audit records, and preserve any necessary evidence privately. Do not copy secret values into tickets, commits, or command arguments. Use a secured incident channel for affected service inventories.
- Inventory database and provider credentials, service-to-service tokens, authentication secrets, and data encryption keys separately. Rotate database/provider access credentials through their authorized control planes with coordinated dependent-service updates, verifying replacement access and revoking the old credential. For suspected active misuse, prioritize containment with the incident owner. Check frontend, API, workers, schedulers and other consumers rather than assuming a single service owns a credential.
- Authentication/signing keys may invalidate existing sessions or tokens. Plan that impact. Do not overwrite data-encryption or credential-vault keys blindly: verify key consumers and encrypted data, backup and recovery access, and a supported re-encryption/key-version migration before retiring the old key. Never use a public test fixture to handle real credentials.
- Prevent recurrence at the build boundary. Prefer the existing gated off-host image-build path with only allowlisted public build inputs and immutable image provenance. Inject private credentials at runtime through the authorized deployment mechanism, not as build arguments. Check the actual orchestrator behavior; removing an ARG from a Dockerfile does not guarantee the orchestrator stops printing it. Validate any build-only secret requirement and use supported non-logged secret mounts if needed. A successful build does not prove secret isolation.
- Respect the production deployment freeze and independent auto-deploy controls. Require CI evidence for the exact release SHA, approved release and rollback plan, and verification of runtime SHA and service readiness before declaring synchronization complete. Do not use this diagnostic as a reason to bypass release gates.

This procedure and tool do not rotate credentials, change Easypanel configuration, erase logs, or authorize production deployments.
