# Revisión de compatibilidad de componentes — NO-GO de producción

## Alcance y evidencia

Comparación del código registrado en Easypanel, `b69855b48397b0a315bfe802bdde68c1371603a3`, con `1227cb545f0d10951b392b37ef1e87dbee58a942`: 140 commits por delante, cero por detrás. El SHA registrado en el panel no acredita la imagen ni el proceso efectivo. La comparación de rutas y blobs no es una prueba de coexistencia de runtimes.

- No aparecen cambios en `interpreters-api/`, `scripts/roleplay-audio-worker.ts`, dependencias compartidas del worker copiadas por Dockerfile, esquema Prisma, migraciones originales o archivos de dependencias en la comparación.
- Los Dockerfiles API y worker, `prisma/schema.prisma` y los lockfiles raíz/API coinciden por blob. El contexto común `.dockerignore` y los controles de construcción/publicación sí cambiaron. No inferir que dos construcciones producirán el mismo digest; las imágenes base, entorno y herramientas pueden variar.
- Las rutas Next.js de inicio de Roleplay y archivado/restauración de biblioteca sí cambiaron. El inicio de candidatos exige ejercicios completos y añade condiciones al compare-and-set; la biblioteca conserva respuestas de escritura confirmada aunque falle la invalidación de caché.

## Contrato HTTP de inicio de Roleplay

| Ruta Next.js | Respuesta histórica de éxito conservada | Diferencia deliberada |
| --- | --- | --- |
| POST /api/roleplay/start | success, data.sessionId, data.baseAudioUrl (string o null) | 409 para ejercicio incompleto antes de transición, validación de acceso o cookie |
| POST /api/roleplay/session/[id]/start | success, data.sessionId, data.status, data.resumed (boolean) | 409 para ejercicio incompleto al iniciar o reanudar |

Se añaden ocho casos con los handlers actuales y dependencias simuladas: dos para invitación y seis para inicio directo. Se verifica la forma exacta de las respuestas de éxito históricas, privacidad Cache-Control/Vary, cookie de invitación, rechazo de un ejercicio parcialmente incompleto y ausencia de escrituras en el rechazo. Las pruebas no ejecutan binarios históricos, navegador antiguo ni servicios combinados. El guard no demuestra que el audio sea reproducible.

## Matriz de coexistencia pendiente

| Combinación | Evidencia disponible | Estado |
| --- | --- | --- |
| Frontend candidato + API registrada | Revisión de fuentes y contratos de inicio Next.js | No verificada en runtime |
| Frontend registrado + API candidata | Fuentes API sin cambios observados | No verificada en runtime |
| Worker registrado + productores candidatos | Fuentes worker y schema sin cambios observados | No verificada en runtime |
| Worker candidato + productores registrados | Fuentes worker y schema sin cambios observados | No verificada en runtime |
| Rollback de frontend | La revisión anterior no tiene el guard de candidato añadido | Riesgo de regresión; no asumir seguro |

Para ensayar la matriz, obtener imágenes verificadas por digest de ambas revisiones, usar una copia sintética representativa del esquema real (incluida su deriva), configuración exclusiva de prueba y proveedores simulados. Verificar autenticación, sesión, API, estados/claims de cola, Storage y rechazo de ejercicios incompletos. No dirigir pruebas hacia producción. No restaurar la versión histórica si vuelve a permitir un ejercicio incompleto; seleccionar una revisión de recuperación que conserve la protección o mantener contención y escalar.

Las ocho comprobaciones CI y la aprobación operativa siguen siendo obligatorias. Persisten los bloqueos de Auto Deploy externo, identidad efectiva, digests recuperables, respaldo real, credenciales y reconciliación Prisma. Este informe y sus pruebas no autorizan publicación, migración, rollback ni despliegue.

## Real PostgreSQL worker lease rehearsal

The existing claim SQL and guarded completion transaction body are extracted into the existing worker lease module, already included by Dockerfile.worker. The worker invokes the same operations with the same owner, five-minute lease and transaction boundaries; no queue schema or retry policy is changed. The isolated CI verifier uses the existing strict local target guard, a fresh random database, the exact checksum-reviewed queue migration, a minimal synthetic response projection and two independently configured Prisma clients. It verifies duplicate source rejection, SKIP LOCKED while the first transaction is uncommitted, fresh lease exclusion, stale lease reclaim with incremented attempts, old owner completion rejection, winning owner atomic READY/COMPLETED publication, repeated completion rejection, rollback when the response is absent and exclusion of exhausted jobs. No waiting five minutes: only a synthetic timestamp is aged. No real audio is downloaded, converted or uploaded; paths are fixture strings. The database is removed on exit. CI execution is required before claiming success.

This is a test of the current database claim/completion contract, not a two-image compatibility certification. Failure notification, heartbeat timing, graceful drain, Storage objects and the actual failure cleanup path are outside its scope. The extracted helpers do not authorize deployment; production freeze and independent operational checks remain required.

## Private conversion workspace and synthetic FFmpeg lifecycle

Each conversion creates its own private mkdtemp directory, writes the source exclusively with mode 0600 on POSIX, and removes only that directory in finally. Cleanup failure emits a fixed warning without paths or provider errors. The output is still uploaded to a unique attempt path with upsert=false; no remote deletion or automatic orphan collection is added. An abrupt process kill may leave local temporary files, and a lost upload or database acknowledgement may leave an unreferenced remote object. Neither should be treated as proof that deletion is safe.

The new Node Vitest suite uses real FFmpeg with a generated 0.3-second sine wave, decodes the produced MP3 independently, checks private POSIX modes and cleanup, and simulates the Storage boundary without network or real credentials. It tests distinct immutable paths, download failure, zero/over-limit source sizes, corrupt audio, explicit upload error and a simulated lost acknowledgement followed by another attempt. The simulated object store preserves original and uncertain output. These tests require the bundled FFmpeg binary and successful CI execution. They do not certify actual Supabase availability, real network interruption, process-kill cleanup, database/Storage atomicity or orphan deletion safety. Production remains frozen.

## Staged review of potentially unreferenced worker audio objects

The pure server-only classifier `src/lib/roleplay/audio-orphan-review.ts` accepts two independently supplied observations of one object in the legacy `roleplay-audio` bucket. It recognizes only the worker's UUIDv4 attempt suffix derived from an exact WebM source key. Legacy MP3s, malformed keys and other buckets remain outside the supported evidence scope. An existing reference or active job protects the object. Review-only requires matching scope, path, version, size and modification time, a completed job, a READY response for the same source pointing to another distinct worker attempt, presence of both source and published object, complete inventories and cross-consumer reference coverage, confirmed writer containment and no uncertain operations. Conservative rehearsal thresholds are 24 hours of age at first observation, at least one hour between observations and a second observation no older than five minutes. They are not an approved retention policy.

Before any real evidence collection, an authorized operator must identify the actual Storage project and database, enumerate all pages and prefixes, reconcile direct paths and historical public/signed URLs across sessions, scenarios, responses, job records, other consumers, reservations and detached metadata, and establish trustworthy object version evidence and stable observations while writers are contained. A missing row, unavailable provider metadata, ambiguous URL, inconsistent scope or partial inventory is unresolved. Do not retain raw signed URLs or candidate identifiers in shared reports. The classifier cannot verify these caller-supplied claims, object contents, or global reference completeness. No collector, provider adapter, CLI, UI, scheduler or deletion path is installed.

All outcomes explicitly deny deletion and mutation. REVIEW_ONLY is a hypothesis for manual investigation, not proof of an orphan or authorization to remove an object. Never turn it into automatic deletion, even after the thresholds elapse. No production queries, uploads or removals are part of the tests. Real reconciliation and cleanup remain separate reviewed operations subject to the incident freeze, retention/privacy obligations, independently verified backup and maintenance approval.

## Supplied paginated inventory evidence — review only

The server-only module `src/lib/roleplay/audio-storage-inventory-evidence.ts` validates separately supplied manifests and pages for objects and reference rows. Both streams must have the same independently established scope ID; each stream has its own snapshot ID and independently counted expected rows. Every page must match its manifest, use the previous page's final key as its cursor, and progress strictly in ASCII lexical order without repeated keys. An explicit terminal page and exact row counts are mandatory; empty data requires an explicit zero-count terminal page. Limits of 100 pages and 1000 rows per page fail closed rather than silently truncating. This is a staged in-memory verifier, not an actual Supabase paginator.

The trusted evidence collector must bind direct paths to the exact project and legacy roleplay-audio bucket before supplying them. Canonical public, authenticated and signed Storage URLs for the same HTTPS origin and bucket are resolved to their raw object keys; signed tokens are not returned or used as identity. Other origins, buckets, noncanonical paths, encoded keys, ambiguous query parameters and unknown formats are unresolved. The reference stream must include every relevant non-null reference with a unique row key, even when several references point to the same object. No URL is fetched. Only aggregate counts and presence flags are returned; there is no deletion or mutation authorization.

CONSISTENT means that the supplied batches satisfy structural checks, not that their manifests are authentic, the underlying database and Storage snapshots were coordinated, the reference set is complete, or the objects exist at present. The verifier does not prove object version/size, writer containment or all-consumer coverage, and its result must not automatically set the orphan classifier's completeness flags. Real inventory adapters, independent manifests, provider pagination and prefix traversal, scoped authorization, data minimization and operational containment remain unverified. No production reads, provider calls, retention changes or deletion are performed. Unit cases exercise missing and repeated pages, count/scope/snapshot/cursor mismatch, empty batches, historical URL ambiguity, duplicate reference keys and redacted aggregate output. CI is required before declaring the tests passed.
