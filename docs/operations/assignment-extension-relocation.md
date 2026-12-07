# Experimental assignment exclusion / btree_gist relocation

This is a synthetic PostgreSQL 17 compatibility test, not a production migration. The fixture reproduces the assignment rule: equality on interpreter and account IDs and overlap of a half-open date range, with an inclusive end date and an open-ended alternative. No production rows, credentials, endpoints or database identities are used.

The isolated test creates its own extension and assignment fixture, captures constraint/index/extension OIDs, verifies allowed adjacent ranges and independent account/interpreter pairs, rejects overlap and conflicting updates, relocates the extension inside a transaction, repeats checks, verifies an existing constraint under a restricted writer role, creates a fresh exclusion constraint with an explicit search path, and rolls back. It verifies original OIDs, index readiness, namespace and original row count after rollback. It does not commit the relocation.

The existing isolated PostgreSQL workflow gets a second independent job on PostgreSQL 17. The original archive test remains on PostgreSQL 16. Both are required for the workflow to be green. Main pushes always run the workflow; relevant PR changes include the new fixture path.

## Limits and operational gates

A passing synthetic test is not proof that all production dependencies, extension version, grants, extension schema privileges, application search paths, deployment scripts or long-running transactions are compatible. Before any actual move, inventory dependencies and privileges in the target database, review migration/schema-drift implications, confirm backup/recovery, test against a representative sanitized clone and plan locks, maintenance and rollback. Do not execute this fixture against production. Do not change the production extension or apply a migration during the deployment freeze. Credential rotation is a separate critical incident-response step; this test does not remediate credential exposure.
