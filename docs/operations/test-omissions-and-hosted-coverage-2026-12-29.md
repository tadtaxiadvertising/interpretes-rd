# Checkpoint de pruebas omitidas y cobertura hospedada

Fecha del inventario 2026-12-29. Este registro corresponde a las 23 pruebas omitidas en el checkpoint previo del candidato. No cambia guardas ni variables CI.

## Pruebas omitidas

| # | Archivo y prueba | Guarda o dependencia | Entorno requerido | Riesgo cubierto | Ejecución aislada |
|---:|---|---|---|---|---|
| 1 | `src/lib/recruitment/__tests__/candidate-global-search.pilot.test.ts` — matches pattern characters literally and ANDs terms across fields | `CI=true`, `GITHUB_ACTIONS=true`, `RECRUITMENT_ISOLATED_SEARCH_PILOT=true`, no producción | GitHub Actions y PostgreSQL local en 5432 con `recruitment_search_test` | Búsqueda literal y términos combinados mediante Prisma/PostgreSQL real | No en esta sesión. La guarda exige GitHub Actions y la base prevista no está configurada |
| 2 | mismo archivo — keeps stable tie-break ordering and excludes lookahead from returned records | Misma guarda | Mismo entorno | Orden estable y límite/lookahead de paginación | No por la misma guarda y dependencia |
| 3 | mismo archivo — fails safely under a real database lock and recovers after release | Misma guarda | Mismo entorno y bloqueo PostgreSQL real | Timeout de lock y recuperación | No por la misma guarda y dependencia |
| 4 | mismo archivo — denies search when the actual linked profile is demoted or absent | Misma guarda | Mismo entorno con perfiles sintéticos persistidos | Autorización según vínculo real y rol | No por la misma guarda y dependencia |
| 5 | `src/lib/roleplay/audio-reference-inventory-postgres.test.ts` — preserves referenced attempts and never promotes partial evidence to deletion authority | `CI_AUDIO_REFERENCE_REHEARSAL=true` | CI opt-in con PostgreSQL descartable y fixtures de inventario | Referencias concurrentes y prohibición de borrar con evidencia parcial | No. Guardar la opción como CI requeriría falsear el contexto CI |
| 6 | `src/lib/roleplay/direct-upload-guarded-storage.pilot.test.ts` — admits one real write across separate Prisma clients and recovers by decoding existing bytes | `ROLEPLAY_ISOLATED_STORAGE_PILOT=true`, CI y GitHub Actions verdaderos, archivo local de estado, no producción | Supabase local en 54321, PostgreSQL en 54322 y credencial sintética de servicio | Escritura única, bytes recuperados y clientes Prisma independientes | No. Supabase local y el archivo de estado no están disponibles |
| 7 | `src/lib/roleplay/group-audio-storage-port.pilot.test.ts` — writes exactly once, recovers lost acknowledgement, rejects overwrite and does not recycle an absent object | Misma guarda de Storage pilot | Supabase Storage local real y PostgreSQL CI | ACK perdido, no sobrescritura y no reutilización de objeto ausente | No. El endpoint local de Storage no está disponible |
| 8 | `src/lib/roleplay/group-transaction-publisher.pilot.test.ts` — commits one publication, recovers receipt, excludes occupied owners and rolls back a partial group | `ROLEPLAY_ISOLATED_GROUP_PUBLISHER=true`, CI y GitHub Actions verdaderos, no producción | PostgreSQL 55439 y base sintética del publisher | Atomicidad, replay de recibo, exclusión de ownership y rollback | No. PostgreSQL está disponible, pero la guarda exige GitHub Actions y no se falseó |
| 9 | `src/lib/roleplay/qa-revision-read.pilot.test.ts` — decodes actual PostgreSQL arrays, dates and JSON through the application adapter | `ROLEPLAY_ISOLATED_QA_REVISION_PILOT=true`, CI y GitHub Actions verdaderos, no producción | PostgreSQL local 5432 y `roleplay_qa_revision_test` | Decodificación real de tipos PostgreSQL por Prisma | No. Endpoint/puerto previsto no disponible y guarda CI cerrada |
| 10 | mismo archivo — serializes hard deletion against even a non-cooperating FK-backed session insertion | Misma guarda | Mismo PostgreSQL y fixture de FK | Carrera entre borrado y nueva sesión referenciada | No por la misma guarda y dependencia |
| 11 | `src/lib/transcription/studio-flow.e2e.test.ts` — uploads, enqueues idempotently, processes via worker and exports SRT | `TRANSCRIPTION_E2E_DATABASE_URL` | PostgreSQL 17 descartable con nueve migraciones de transcripción y FFmpeg local; Storage y proveedor sintéticos | Flujo completo, idempotencia, worker, reconstrucción y SRT | Sí. Ejecutada en base temporal local PostgreSQL 17.12; pasó |
| 12 | mismo archivo — resumes an authenticated batch after a refused authorization | Misma variable opt-in | Mismo entorno | Reanudación autenticada y rechazo de autorización | Sí. Ejecutada; pasó |
| 13 | mismo archivo — serializes concurrent service jobs without blocking the second worker | Misma variable opt-in | Mismo entorno | Serialización entre workers y progreso del segundo | Sí. Ejecutada; pasó |
| 14 | mismo archivo — reviews a completed synthetic batch with a simulated provider and owner binding | Misma variable opt-in | Mismo entorno | Revisión con proveedor simulado y vínculo de propietario | Sí. Ejecutada; pasó |
| 15 | mismo archivo — fails closed without flags and never writes when the source is missing | Misma variable opt-in | Mismo entorno | Denegación segura y ausencia de escritura para origen faltante | Sí. Ejecutada; pasó |
| 16 | `src/lib/recruitment/document-malware-scan.test.ts` — streams exact bytes with network-order length and accepts only the complete clean reply | `process.platform !== 'win32'` | Linux/macOS y socket Unix sintético | Framing exacto y aceptación de respuesta completa | No en Windows. Requiere socket Unix |
| 17 | mismo archivo — classifies scanner reply `stream: Synthetic.Signature FOUND` as blocked | Misma guarda | Socket Unix sintético | Rechazo de firma detectada | No en Windows |
| 18 | mismo archivo — classifies scanner reply `stream: limit exceeded ERROR` as unavailable | Misma guarda | Socket Unix sintético | Error del escáner se degrada a no disponible | No en Windows |
| 19 | mismo archivo — classifies scanner reply `stream: OK` without terminator as unavailable | Misma guarda | Socket Unix sintético | Respuesta truncada | No en Windows |
| 20 | mismo archivo — classifies `stream: OK` followed by unexpected bytes as unavailable | Misma guarda | Socket Unix sintético | Bytes extra no aceptados | No en Windows |
| 21 | mismo archivo — classifies a 1025-character reply as unavailable | Misma guarda | Socket Unix sintético | Límite de longitud de respuesta | No en Windows |
| 22 | mismo archivo — returns unavailable for absent daemon and enforces a total deadline | Misma guarda | Socket Unix sintético y reloj de Linux/macOS | Daemon ausente y deadline total | No en Windows |
| 23 | mismo archivo — limits concurrent scans and rejects oversized input before connecting | Misma guarda | Socket Unix sintético | Límite de concurrencia y rechazo previo de entrada sobredimensionada | No en Windows |

## Revisión de workflows versionados

Esta revisión lee YAML y scripts locales. No ejecuta workflows hospedados ni atribuye sus resultados al SHA actual.

| Control | Cobertura que existe en el repositorio | Límite de evidencia |
|---|---|---|
| PostgreSQL 17 | Servicios PostgreSQL fijados por digest y pilotos con consultas reales; el suite de transcripción pasó localmente en PostgreSQL 17.12. | El nombre del digest por sí solo no acredita versión. El job debe conservar una consulta de versión del servidor efectivo para cada ruta de certificación que lo afirme |
| Worker Linux | `deploy.yml` compila y ejercita el worker en Ubuntu, y `worker-image-smoke.yml` construye y verifica la imagen Linux. | No ejecutado para el SHA local en hospedado. La validación nueva del fencing corrió en Windows contra PostgreSQL 17.12 |
| Storage SDK | Los pilotos de Storage usan `@supabase/supabase-js` y un servicio local. El runtime worker de CI integra SDK real contra un servidor HTTP sintético. | No equivale a Storage hospedado o productivo; los pilotos tienen guardas explícitas |
| Auth E2E | `isolated-integration.yml` ejecuta Chromium contra una aplicación local y datos sintéticos; hay pruebas de límites anónimos. | La evidencia inspeccionada no prueba un ciclo autenticado completo contra el proveedor de identidad real |
| Restauración sintética | `isolated-candidate-backup-restore.yml` y runbooks existentes ejercitan restauración y empaquetado sintéticos. | No acredita respaldo ni restauración productivos. S23 permanece pendiente |
| Build de imágenes | `deploy.yml` compila frontend, API y worker. `worker-image-smoke.yml` vuelve a construir la imagen worker en Linux. | No hubo build Docker para este SHA local durante esta sesión |
| Escaneo de vulnerabilidades | `deploy.yml` ejecuta auditoría fail-closed de dependencias raíz y API, incluyendo dependencias de producción. | No se encontró escaneo de vulnerabilidades de capas de imágenes en los workflows revisados |
| Secret scanning | `secret-scan.yml` usa Gitleaks para cambios introducidos y prueba detección/redacción sintética. | Esto no acredita configuración administrativa de GitHub Secret Scanning o Push Protection ni sustituye revisión de secretos en artefactos |

No se añadió workflow nuevo. Las brechas requieren evidencia hospedada o decisión de alcance de seguridad, y no justifican activar un workflow ni cambiar controles durante NO_GO.
