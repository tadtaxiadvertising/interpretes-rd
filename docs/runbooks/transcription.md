# Runbook: transcripción privada y revisión de texto en Audio Studio

Estado documentado: 2026-11-30, rama `finish/transcription-safely-20261130` rebasada sobre `origin/main` `0fec2bc9`. Este runbook describe el código verificado localmente; **no implica que las migraciones estén aplicadas en producción, que las flags estén activas ni que Groq haya sido probado con datos reales**.

## 1. Estado y límites

Implementado y probado localmente:

- Librerías de cuotas, bóveda/rotación, selección, fragmentos, trabajos, fuente privada y limpieza en `src/lib/transcription/`.
- Piloto único de MP3 sintético: `POST /api/admin/roleplays/studio/transcription` (sin persistencia, flag propia).
- Estado real de progreso por fuente propia: `GET /api/admin/roleplays/studio/transcription/status` (solo agregados; nunca texto, digests ni URLs firmadas).
- Carga de fuente sintética a almacenamiento privado: `POST /api/admin/roleplays/studio/transcription/sources` (máximo 32 MiB por archivo y 128 MiB de presupuesto total; reserva durable antes de subir; sin sobreescritura ni reintento automático). Publicar en `READY` encola un job `audio_studio` de forma idempotente.
- Contrato de worker con identidad de servicio (`runOneServiceTranscriptionJob`, `loadServiceStudioSource`): sin cookies, doble reautorización y verificación de bytes. El job es sólo disparador durable: el worker drena el ledger de fragmentos, reconstruye y cierra el job con el transcript.resultado. El claim y el fragmento compartido son monohilo con espera, nunca `blocked` por concurrencia. El único invocador programado es `POST /api/cron/transcription-worker`, autenticado con un secreto dedicado de 64 hex; una llamada procesa como máximo un job.
- Scheduler dedicado: `POST /api/cron/transcription-worker`. La ruta no acepta cuerpo, cookies ni identidad de usuario; exige `Authorization: Bearer <TRANSCRIPTION_WORKER_CRON_SECRET>` (64 hex, fail-closed si falta) y responde 503 antes de abrir la base de datos si las flags del worker están apagadas. Los desenlaces durables (`idle`, `completed`, `deferred`, `review_required`, `failed`, `lease_lost`) devuelven 200 para que el planificador no reintente un job terminal; una segunda invocación simultánea en el mismo proceso recibe 429 `busy` con `Retry-After: 60` y un fallo interno devuelve 503 sin detalles. Un `AbortSignal` ya cancelado no reclama ni falla ningún job. El claim usa `FOR UPDATE SKIP LOCKED`, por lo que ejecuciones solapadas entre procesos no duplican trabajo. La tarea programada externa (Easypanel o cron operativo) **no está configurada en producción**.
- Resultado SRT owner-bound y reconstruido sólo con todos los fragmentos completos: `GET /api/admin/roleplays/studio/transcription/result`.
- UI `PrivateTranscriptionPanel`: consentimiento, carga, progreso, cuota, revisión, cancelación e importación del SRT al revisor editorial existente. Los estados terminales (503/429/error/revisión/cancelación) detienen el sondeo; no hay reintento automático.
- Revisión de texto advisory: `POST /api/admin/roleplays/studio/transcription/review` (manual, sólo tras SRT completo, ventanas de 4 000 caracteres y 20 000 por solicitud, sin auto-aplicación). Conecta `groq-text.ts` a la UI; el adaptador real sólo se construye si pasan las flags y el proveedor se simula en las pruebas.
- Control de origen en `silences`, `export`, piloto y las rutas nuevas.
- Pruebas unitarias y verificación de migraciones en PostgreSQL desechable.

Pendiente, por lo tanto **no listo para producción**:

- Configurar el scheduler en producción (tarea programada de Easypanel o cron operativo que invoque `POST /api/cron/transcription-worker`) y activar las flags. El endpoint y su autenticación ya existen y están probados localmente, pero la tarea no se ha creado ni ejecutado contra producción.
- Prueba real autorizada a Groq (audio y texto), confirmación documentada de gratuidad y límites, y despliegue.

## 2. Flags (todas desactivadas por defecto)

Mantener estos valores hasta pasar las puertas de seguridad y recibir autorización explícita:

| Variable | Valor seguro |
|---|---|
| `TRANSCRIPTION_ENABLED` | `false` |
| `TRANSCRIPTION_FREE_ONLY` | `true` |
| `TRANSCRIPTION_TEXT_ENABLED` | `false` |
| `GROQ_EXTERNAL_TEXT_APPROVED` | `false` |
| `GROQ_EXTERNAL_AUDIO_APPROVED` | `false` |
| `GROQ_FREE_TIER_CONFIRMED` | `false` |
| `TRANSCRIPTION_WORKER_ENABLED` | `false` |
| `TRANSCRIPTION_WORKER_CRON_SECRET` | vacío; sin secreto de 64 hex el endpoint de scheduler rechaza todo |
| `TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED` | `false` |
| `TRANSCRIPTION_STUDIO_PILOT_ENABLED` | `false` |
| `TRANSCRIPTION_VAULT_ENABLED` | `false` |
| `TRANSCRIPTION_VAULT_PROBE_ENABLED` | `false` |
| `TRANSCRIPTION_VAULT_ROTATION_ENABLED` | `false` |
| `TRANSCRIPTION_CREDENTIAL_SOURCE` | `environment` |
| `TRANSCRIPTION_USAGE_MONITOR_ENABLED` | `false` |
| `TRANSCRIPTION_PRIVATE_SOURCE_ENABLED` | `false` |
| `TRANSCRIPTION_PRIVATE_UPLOAD_ENABLED` | `false` |
| `TRANSCRIPTION_STORAGE_APPROVED` | `false` |
| `TRANSCRIPTION_STORAGE_CLEANUP_ENABLED` | `false` |
| `TRANSCRIPTION_STORAGE_MAINTENANCE` | `false` (si es `true`, toda operación se bloquea) |
| `TRANSCRIPTION_STORAGE_BUDGET_BYTES` | vacío; máximo admitido 134217728 |
| `GROQ_API_KEY` y cuotas `GROQ_AUDIO_*` / `GROQ_TEXT_*` | vacíos |
| `FRONTEND_ORIGIN` | origen exacto del Studio, sin barra final ni comodines |

Nunca usar `NEXT_PUBLIC_*` para credenciales. No añadir OpenRouter a la aplicación: es el proveedor del agente de desarrollo, no de la app.

## 3. Migraciones

Las nueve migraciones manuales están en `scripts/migrations/` y no las aplica el despliegue automático. Orden de dependencias, verificado dos veces en contenedor desechable:

1. `transcription-quota-ledger.sql`
2. `transcription-jobs.sql`
3. `transcription-credential-vault.sql`
4. `transcription-credential-selection.sql`
5. `transcription-text-quota.sql`
6. `transcription-fragments.sql`
7. `transcription-studio-sources.sql`
8. `transcription-studio-source-release.sql`
9. `transcription-studio-batch-fence.sql`

Verificación aislada (no apunta a producción):

```bash
POSTGRES_CONTAINER=<contenedor-desechable> bash scripts/ci/verify-transcription-postgres.sh
```

El script comprueba idempotencia, ocho tablas con RLS, ausencia de privilegios para `anon`/`authenticated`/`service_role`, inmutabilidad del origen, leases, presupuesto de almacenamiento, límite de un lote por fuente y retención máxima de 24 h. En Windows con checkout CRLF, canonicalizar saltos de línea antes de ejecutarlo; no editar el script del repositorio por este motivo.

### E2E sintético con proveedor simulado

`src/lib/transcription/studio-flow.e2e.test.ts` sólo se ejecuta si existe `TRANSCRIPTION_E2E_DATABASE_URL`; en `npm test` normal queda omitido. Cubre, sin red externa y sin datos reales:

- carga privada con storage/fetch simulados: reserva, `upload`, verificación de bytes, `READY` y `enqueue` idempotente;
- worker con identidad de servicio: job reclamado, fuente verificada, dos fragmentos reales con FFmpeg, proveedor simulado, reconstrucción y cierre de `jobs.result`;
- reanudación autenticada del ledger canónico: un fragmento completado, una autorización rechazada sin envío y reanudación segura del segundo fragmento;
- dos jobs concurrentes: el segundo permanece `PENDING` mientras el primero despacha, ambos terminan `COMPLETED` y cada fuente obtiene su SRT;
- `status` con agregados reales, `result` con SRT owner-bound y aislamiento frente a otro administrador;
- revisión de texto owner-bound sobre el lote completo con reviewer simulado: texto exacto, sugerencias advisory, aislamiento entre administradores y flag de texto fail-closed;
- degradación fail-closed por flags y fuente inexistente.

```bash
TRANSCRIPTION_E2E_DATABASE_URL=postgresql://postgres:<fixture>@127.0.0.1:<puerto>/transcription_test \
  npx --no-install vitest run src/lib/transcription/studio-flow.e2e.test.ts
```

El caso de worker comprueba que `status` muestra `2/2` y `result` devuelve el SRT con los dos fragmentos; ya no hay aserción del antiguo hueco P1.

Antes de cualquier aplicación en producción: backup restaurable, confirmar la base correcta, revisar filas existentes y ejecutar el script contra un clon desechable. No eliminar registros de `storage.objects` ni liberar presupuesto sin evidencia de borrado; los IDs retirados no se reutilizan.

## 4. Endpoints administrativos

| Endpoint | Guardas | Resultado |
|---|---|---|
| `POST /api/admin/roleplays/studio/transcription` | admin, bearer coherente, mismo `FRONTEND_ORIGIN`, consent header, rate limit, MP3 ≤15 MiB | SRT en memoria; nada se guarda |
| `GET /api/admin/roleplays/studio/transcription/status?sourceId=<uuid>` | admin, bearer coherente, rate limit, `Origin`/`Sec-Fetch-Site` | sólo agregados de la fuente propia; 503 si flags apagadas |
| `POST /api/admin/roleplays/studio/transcription/sources` | admin, bearer coherente, mismo origen, `x-transcription-consent: synthetic-only`, flags de almacenamiento, rate limit, 32 MiB, UUID generado en servidor | `{success,id,status}`; nunca URL firmada; encola el job al publicar |
| `GET /api/admin/roleplays/studio/transcription/result?sourceId=<uuid>&batchId=<uuid>` | admin, bearer coherente, `Origin`/`Sec-Fetch-Site`, rate limit, flags de fragmentos | SRT de 1 MB máximo sólo si todos los fragmentos están completos; 409 si está incompleto |
| `POST /api/admin/roleplays/studio/transcription/review` | admin, bearer coherente, `Origin` exacto, rate limit 6/min, cuerpo JSON ≤4 KiB, flags de texto | sugerencias advisory sobre el lote completo; nunca aplica cambios, nunca devuelve texto parcial ni payload del proveedor |
| `POST /api/cron/transcription-worker` | `Authorization: Bearer <TRANSCRIPTION_WORKER_CRON_SECRET>` (64 hex, fail-closed), flags del worker, sin cuerpo ni cookies | 401 sin secreto válido; 429 si ya hay una invocación en curso; 503 desactivado o fallo interno sin detalles; 200 con el desenlace durable; procesa como máximo un job |

Todas devuelven `Cache-Control: private, no-store` y `Vary` adecuado. `processOneAuthenticatedStudioFragment` y `processOneTranscriptionJob` siguen siendo entradas internas sin exposición HTTP. `runOneServiceTranscriptionJob` sólo se invoca desde el endpoint de scheduler dedicado, una vez por solicitud.

### Programación operativa

La tarea programada externa es `.github/workflows/transcription-worker-cron.yml` (cada 5 minutos y `workflow_dispatch`). Es inerte hasta configurar deliberadamente en el repositorio:

- `vars.TRANSCRIPTION_CRON_ENABLED = true`
- `vars.TRANSCRIPTION_CRON_TARGET_URL = https://<host-del-frontend>/api/cron/transcription-worker`
- `secrets.TRANSCRIPTION_WORKER_CRON_SECRET` (64 hex, distinto de `CRON_SECRET`)

Mientras la variable no exista, el job se omite y no genera fallos recurrentes. El workflow trata 200 como éxito durable, 429 como aviso (`Retry-After`), y cualquier otro código como fallo visible sin reintento automático. El timeout del job (10 min) cubre el lease de 5 minutos; una ejecución sólo drena un job. La ruta es pública en el edge (`/api/cron/`) porque el planificador no tiene sesión; la autorización es exclusivamente el secreto dedicado.

Equivalente manual (nunca pegar el secreto en el historial de shell ni en logs):

```bash
curl -fsS -X POST "https://<host-del-frontend>/api/cron/transcription-worker" \
  -H "Authorization: Bearer ${TRANSCRIPTION_WORKER_CRON_SECRET}"
```

## 5. Rollback y recuperación

- Las migraciones son aditivas: no hay `DROP`, ni borrado de tablas, ni reutilización de IDs retirados. Para revertir código, basta devolver las flags a `false` y restaurar los archivos del commit anterior; no hace falta eliminar datos.
- Una carga incierta deja la reserva contabilizada y el manifest en `STAGED`: no reintentar ciegamente. La limpieza es un modo de mantenimiento explícito y no debe ejecutarse sobre datos reales sin aprobación.
- Ante commit ambiguo, timeout externo o HTTP 429, el fragmento pasa a `REVIEW_REQUIRED`; no se reenvía automáticamente.
- Happy Scribe y la edición manual se conservan; nada de este flujo los sustituye.

## 6. Verificación ejecutada en esta rama

- `npm test -- src/components/VersionGuard.test.tsx`: 13/13, sin unhandled errors (antes: 1 error de CI).
- `npm test -- src/lib/transcription src/app/api/admin/roleplays/studio/transcription`: 24 archivos / 145 tests; luego 3 archivos / 26 tests tras añadir la carga.
- Rutas Studio (`silences`, `export`, piloto): 4 archivos / 49 tests.
- Bloque de worker/resultado/UI: 16/16 carga+worker, 11/11 resultado, 5/5 panel.
- Suite relacionada ampliada final: 36 archivos / 248 tests PASS (`src/lib/transcription`, `src/app/api/admin/roleplays/studio`, panel y `VersionGuard`).
- `npx --no-install tsc --noEmit` y `npx --no-install eslint <archivos tocados>`: sin salida; las tres advertencias restantes de `page.tsx` son preexistentes.
- PostgreSQL desechable: 9 migraciones dos veces; consultas de estado, worker y resultado con propietarios sintéticos; lease, revocación, idempotencia de `enqueue` y `EXPLAIN` con índices existentes.
- E2E sintético `studio-flow.e2e.test.ts` contra PostgreSQL desechable: **5/5 PASS** (~21 s), con las 9 migraciones aplicadas dos veces: carga→cola→worker→fragmentos (2)→reconstrucción→SRT, reanudación autenticada, concurrencia serializada, revisión de texto owner-bound con reviewer simulado, aislamiento por propietario y fail-closed. Confirma el puente P1 resuelto, el guard compartido sin falsos `REVIEW_REQUIRED` y la consulta real de revisión de texto. Contenedor eliminado al terminar.
- Serialización, puente, UI y revisión de texto: 31/31 unitarias dirigidas + 8/8 del panel + 17/17 nuevas de texto (orquestador y endpoint); suite relacionada 267 PASS + 5 omitidos; `npm run lint` 0 errores/6 advertencias preexistentes; `npm run build` PASS (`1UiqmTzkttoc-FTsa9ZQP`). Los timeouts de pruebas UI de Studio (lector SRT largo, vista de recorte, reproducción en pares) se reproducen sin los módulos tocados: preexistentes, no bloqueantes para este cambio.
- Scheduler (iteración 13): 16/16 pruebas nuevas (3 del verificador de credencial, 12 de la ruta y 1 del worker cancelado); suite relacionada con `src/app/api/cron/transcription-worker` → 40 archivos PASS + 1 omitido, 293 tests PASS + 5 omitidos; `tsc --noEmit` y ESLint sin salida; `npm run lint` 0 errores/6 advertencias preexistentes; `npm run build` PASS (`rxK5xb7MhHyUeGpRKWUbq`) con `cron/transcription-worker/route` en el manifiesto; `git diff --check` limpio. E2E de regresión tras el guard de aborto: **5/5 PASS** contra PostgreSQL desechable (9 migraciones dos veces), contenedor eliminado. Smoke del artefacto standalone en local: health 200, sin secreto 401, secreto incorrecto 401, secreto correcto con flags apagadas 503 `disabled`, GET 405; proceso detenido. Sin secreto, sin tarea programada y sin ejecución contra producción.
- Despliegue (iteración 14): PR #1430 fusionado en `main` en `323c930e`; CI del SHA final verde (Prisma/TS/ESLint, unitarias + Chromium E2E, Validate & Test, transcription, chromium-profile); deploy manual de `interpreters` en Easypanel con `/api/version` = `323c930e…`. Smoke: health 200, cron GET 405, POST sin/with-wrong-secret 401, secreto correcto 503 `disabled`, 404 localizado, Studio 307, cabeceras `no-store`/`Vary`. `TRANSCRIPTION_WORKER_CRON_SECRET` y la URL del cron configurados; `TRANSCRIPTION_CRON_ENABLED=false` deja el workflow inerte. Prueba real de proveedor bloqueada: sin `GROQ_API_KEY`/`OPENROUTER_API_KEY` en ningún servicio y sin esquema `transcription_private` en producción; no se aplicaron migraciones ni se activaron flags.

## 7. Criterios para declarar listo para despliegue

Sólo cuando existan evidencia de: flujo sintético completo con proveedor simulado, permisos/ownership probados, cuotas persistentes y reserva previa verificada, migraciones en DB desechable, UI usable con estados vacío/cargando/error/cuota/revisión/cancelación (los terminales ya no reintentan), revisión de texto manual con proveedor simulado y sin auto-aplicación, endpoint de scheduler autenticado y probado, tarea programada configurada en producción, tests/lint/typecheck/build/CI verdes para el SHA final, runbook de rollback validado y aprobación independiente para activar flags y migrar producción. El flujo sintético y el endpoint de scheduler ya están cubiertos localmente; siguen pendientes la configuración de la tarea programada en producción, la prueba real de Groq (audio y texto) y el despliegue.
