# Legacy Roleplay audio privacy preflight — review only

Do not change bucket visibility, delete objects, copy real recordings, or modify persisted references through this proposal. Production deployment freeze and independent credential recovery remain in force.

The existing public bucket and the private direct-upload bucket have different reference grammars. The private reference parser accepts bounded numbered slots in specific UUID/group namespaces, not arbitrary legacy paths. A valid private reference does not prove that a matching object exists or contains the same bytes.

## Library identity barrier

The current `getRoleplaySnapshotHash` includes the stored `baseAudioUrl` for each scenario, alongside editorial fields. Changing only that URL changes the fingerprint. The library archive and editorial topic tables use the fingerprint as their key; a naïve replacement can make previously archived material appear again or lose an editorial choice. Mixed legacy/private scenario snapshots are intentionally rejected by `getReusableRoleplayAudio`. The added synthetic tests document these behaviors without altering them.

## Requirements before an implementation

1. Confirm external deployment containment, credential recovery, backup of database **and actual Storage bytes**, authorized recovery operators and maintenance window.
2. Inventory all readers/writers, exact legacy references (including unrecognized forms), object metadata, active sessions, shared assets, archive/topic keys and existing destination collisions. No raw object paths or signed URLs in CI or public issue discussions.
3. Design a deterministic one-to-one verified source/destination mapping preserving sharing and all scenario metadata; account for private namespace and scenario limit. Copy without overwriting, verify bytes and integrity via authorized Storage operations, and retain source. Do not directly mutate storage metadata tables.
4. Plan the old/new fingerprint mapping for every affected complete snapshot, including duplicates, convergence and collisions with already-existing editorial records. Stop on ambiguous mappings or conflicting decisions; never silently unarchive, merge or discard metadata. Preserve timestamps and actors. Coordinate concurrent catalog actions and creation/assignment workers; recheck expected snapshots and metadata within a reviewed database transaction.
5. Test rollback and replay on isolated fixtures: failed copies, changed source, shared assets, stale writes, mismatched metadata, archive/topic preservation, and interrupted transitions. Verify candidate invitation, session, admin QA, library preview and assignment playback through authorized signing; signed URL issuance alone is not byte or playback verification.
6. Only after verified convergence and separate authorization consider retiring public access. Previously distributed public URLs and caches need separate handling. Retain protected backups and avoid making sensitive material public again as an automatic rollback.

The tests here prove only current pure-function behavior on synthetic inputs. They implement no migration, transaction, authorization, backup, cleanup, or runtime change. No deployment or reactivation is authorized.

## Isolated fingerprint conflict preparation

The server-only `prepareLibraryIdentityMigration` helper accepts proposed canonical old/new hashes, current catalog keys and all existing archive/topic keys including detached records. It deduplicates identical pairs, rejects source splits, destination convergence, occupied destinations, chains/cycles and noncanonical or missing source keys. It returns an immutable sorted review-only plan with `activationAuthorized: false`, or a fixed failure code without a partial plan. Occupied destinations are deliberately rejected even when metadata might match; resolving those cases requires a separate reviewed process. The input limit is a conservative review bound, not a production capacity estimate. The helper does not compute the fingerprints, prove input completeness or storage equivalence, transfer metadata, acquire locks, write data or authorize a migration. No runtime caller is introduced. Synthetic tests only; production freeze unchanged.

## Isolated metadata transfer rehearsal

The editorial topics PostgreSQL workflow exercises the existing archive migration and staged topics schema together in its disposable hosted CI container. Synthetic mappings include archived/restored, topic-only, archive-only, absent and unrelated metadata. The fixture compares complete rows in both directions (including nullable actor/time and microsecond timestamps), checks that a collision in the second table rolls back the first change, and rolls back the outer fixture transaction. This is not a production migration routine: there are no actual sessions, objects, concurrent writers, authorization checks or durable transfer receipts in the fixture. The real catalog and metadata must eventually be locked and revalidated together; no data or deployment activation is authorized by this test.

## Archive writer ordering prerequisite

Archive POST now proposed to read and validate the source snapshot inside its transaction after acquiring the existing fingerprint advisory lock, explicitly using ReadCommitted. A stale source returns 409 without an upsert or cache refresh. The mocked route tests check ordering and a changed reference after lock acquisition. This protects only cooperating writers holding the same lock; it does not lock all source rows, cover noncooperating updates, or establish a complete migration protocol. A future migration must coordinate both old and new identities, all affected source snapshots and every writer, with real multi-session PostgreSQL tests. No migration or production activation is authorized.
