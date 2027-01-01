# Checkpoint de recuperación

Fecha UTC: 2026-12-28
Estado: NO_GO
Rama: codex/recovery-certification-20261227
SHA base: aa572e049cdafb2c8df3a2babd8500926037b91d
Árbol inicial del worktree: limpio

## Evidencia confirmada

- Cuatro workflows completados correctamente para el SHA base.
- Ruleset activo en `main`, con revisión obligatoria y tres checks. La integración no pudo consultar la protección heredada ni probarla mediante un PR de control. No se fusionó nada.
- Los tres jobs de despliegue de `.github/workflows/deploy.yml` conservan `if: ${{ false }}`.
- Frontend y API apuntan a `main`. La API usa `Dockerfile.api`. El historial de API mostró una acción reciente de despliegue, sin correlación suficiente con el digest activo.
- Supabase informa `ACTIVE_HEALTHY`. Una consulta de metadatos no devolvió filas de catálogos y otra consulta devolvió cinco roles con `BYPASSRLS`. La primera respuesta vacía no certifica el estado de tablas o políticas.
- Easypanel mostró valores sensibles en la pantalla de entorno del servicio API. Sus valores se omitieron. Tratar como potencialmente comprometidas las credenciales de base de datos, service role, JWT, Auth, cifrado y configuración pública que la pantalla renderizó.
- El issue #643 describe una corrección ya integrada en el candidato. La ruta actual delega a `reconcileProductionMinutes` y tiene pruebas de autorización, privacidad, entradas y estados de pago.

## Trabajo de esta sesión

Se creó esta carpeta de continuidad con matriz de issues, registro de riesgos, gates, evidencia y handoff. Se confirmó que #643 ya está corregido en el candidato. Se ejecutaron 29 pruebas de conciliación de nómina, 7 pruebas sintéticas de transferencia legacy, Prisma validate, Prisma generate, TypeScript, typecheck de scripts/auditoría, lint y build. Todos completaron correctamente salvo que el primer TypeScript anterior a Prisma generate dio falsos errores de tipos generados. Lint y build reportaron siete warnings existentes. No se cambió lógica de aplicación. Se amplió `e2e/recruitment-duplicate-submit.spec.ts` con carrera de tres navegadores, normalización y conteos de candidato/postulación/evento. El servicio pasó 89/89 pruebas. El archivo E2E pasó 3/3 y los casos de dos/tres navegadores pasaron 6/6 repeticiones con PostgreSQL descartable. #1765 conserva en su head `642d2fe` la política previa de tres intentos sin espera. El candidato y `main` ya comparten el fix `3fc54c1` con cinco intentos limitados y backoff+jitter. No se puede afirmar que el fallo histórico creó duplicados porque su test no llegó al query de conteo. El PR sigue abierto, detrás y requiere revisión. #1693 está DIRTY. Sus dos checks fallan en la misma prueba porque el head expone `Salir del escritorio` y el test busca `Cerrar sin guardar`. En candidato y `main`, `speaker-review` pasa 72/72 y cuatro suites relacionadas pasan 62/62. No se hizo prueba visual responsive en browser real.

En esta continuación se reprodujo en `NewRoleplayForm` la carrera de #1765 donde el mismo token podía representar un paquete reemplazado mientras terminaba la verificación. Se añadió consumo de handoff atado al objeto pendiente, identidad y orden de `File`, tipo, tema, expiración y reserva. Los previews se reservan antes del consumo y se liberan si falla su creación. La regresión fallaba antes del cambio y pasa después. Handoff/importación específica pasó 54/54. Para #1693 se cambió el texto de salida a «Salir del escritorio», se pausa el audio y se paran preescuchas al cambiar de etapa o salir, y se deshabilita la navegación durante importación, análisis, guardado o recuperación. Nueve suites relacionadas pasaron 189/189.

Se ejecutó Chromium real mediante el harness local que monta `RoleplayStudioPage` y sus manejadores, con medios sintéticos. Los recorridos 390/768/1280 pasaron 3/3, incluidos teclado, cambio de etapa, pausa efectiva del reproductor, selección/confirmación conservada, borrador conservado, retorno del foco y ausencia de desbordamiento horizontal. Las capturas sanitizadas están bajo `test-results/audio-studio-benchmark/`. Este harness no acredita login, permisos, DashboardShell, Supabase ni el portal completo autenticado.

Lint completo pasó sin errores y mantiene siete warnings preexistentes. Dos son closures de cleanup de audio que conservan su referencia de componente para cancelar solicitudes/pausar el elemento anterior. Dos corresponden a efectos de navegación de foco disparados por una solicitud puntual. Uno corresponde al preview de límites, que se invalida al cambiar sus estados observados. El efecto de avance de subtítulo usa una referencia consumida antes de actualizar la página, lo que evita repetición. El último warning reporta `aria-description` en el botón de notificaciones, cuya descripción numérica también aparece en el panel desplegable. No se encontraron defectos vinculados al alcance para corregir; ninguno de estos warnings se introdujo en esta continuación.

`npm run build` pasó con Next.js 15.5.29 y Prisma 7.10.1. El entorno local no tiene `AUTH_SECRET`; el log confirmó autenticación fail-closed. No se ejecutó un smoke test autenticado ni se hizo deploy.

El primer intento E2E de reclutamiento requirió incorporar assets estáticos a la salida standalone local del harness. Se conserva esa preparación de prueba. No se convirtió en cambio permanente de aplicación o Docker porque solo evidencia una dependencia de la ejecución local y los artefactos/deploy productivos siguen sin certificarse.

## Bloqueos

- Auto Deploy efectivo, triggers externos, identidad del contenedor, digest, health, capacidad del host y rollback no acreditados.
- Rotación coordinada requiere dueño operativo y continuidad de Auth, DB y datos cifrados.
- Respaldos reales y restauración independiente pendientes.
- S21 original no localizado. Hash esperado no verificado.
- S22 no acreditado. S23 pendiente.
- Informes detallados de vulnerabilidades no están disponibles en el repositorio ni en la integración consultada.

## Próxima acción

Mantener NO_GO y congelación productiva. No se modificaron, fusionaron ni publicaron las ramas de los PR. Los cambios locales están separados en `c86eb9f26` (#1765), `13ae40b28` (#1693) y `35bd67c85` (autorización de Server Actions de calendario). No hay deploy ni smoke test autenticado.

La continuidad de auth encontró una acción sin control de ownership que exponía progreso individual y un tablero agregado. Ahora hay guards y regresiones 4/4. El siguiente paso local y ejecutable es completar la verificación de carrera/reintento de asignación masiva a candidatos elegibles, inspeccionando la transacción y sus pruebas existentes. Luego retomar el inventario de rutas API/acciones restante. Los bloqueos de credenciales, restauración y despliegue permanecen externos y no se deben resolver durante el congelamiento.

Actualización posterior: la inspección encontró lock advisory por candidato en orden estable y revalidación de elegibilidad/sesiones dentro de la transacción. Las suites `bulk-preflight`, `eligibility` y route pasaron 142/142; no se reprodujo defecto. El código del worker de audio ya tiene lease/heartbeat/fencing/retry y 24/24 pruebas unitarias pasaron. Su verificador de crash/recovery necesita un PostgreSQL descartable en `localhost:5432`; el puerto actual pertenece a un servicio no identificado como fixture y se dejó intacto. La prueba real sigue pendiente.

Actualización posterior: #634 se revisó con sus tres caminos. `endCall` y Quick Log Server Action/API escriben ledger/producción transaccionalmente. La alta admin `addManualCall` solo crea `CallSession`; el issue confirma que su alcance contable sigue sin política. Las pruebas de llamadas pertinentes pasaron 56/56. Sigue faltando la clave idempotente persistente y no se activó SQL staged ni se consultaron datos reales.

Actualización posterior: QA y revisiones: fórmula decimal y trigger read-back; PATCH/DELETE con row lock y protección de QA de roleplay; cola por ProductionLog y cursor. Seis suites pasaron 86/86. Acceso/historial pasó 44/44. Menú/roster pasó 10/10 y no se encontró defecto reproducible. Ninguna de estas pruebas certifica integración autenticada de producción.

Siguiente tarea local: completar el inventario #384 de rutas API y Server Actions restantes con pruebas de credenciales mixtas/ownership donde corresponda. Los gates no productivos pendientes incluyen concurrencia PostgreSQL de asignación masiva y worker; el resto de los bloqueos de datos, política y runtime permanece abierto.

## Certificación integral 2026-12-28

Estado general: **NO_GO**. Worktree existente conservado. SHA de código de aplicación certificado localmente `8d55983c0631ce0b5becbab17017519a73d3617f`. Rama `codex/recovery-certification-20261227`, por delante del candidato remoto preservado `aa572e049cdafb2c8df3a2babd8500926037b91d`. Los commits documentales posteriores solo ajustaron la evidencia de este mismo código. Sin push, merge ni despliegue.

### Cambios y control de concurrencia

Los tres commits nuevos del ciclo anterior son `98428cb80` para aislamiento PostgreSQL, `69ebc3d85` para precedencia de credenciales mixtas y `21a7c5e5a` para el inventario de auth/contabilidad. Después se añadieron `147ac15d5`, que extrae la publicación bulk real a `publishBulkRoleplayAssignments` y ordena los locks por ID, y `8d55983c0`, que elimina del árbol actual un JWT estático con claim `service_role` y hace que `scripts/check_schema.py` acepte únicamente loopback y una credencial provista por entorno. La revisión fue solo del archivo y los metadatos del token. No se ejecutó contra Supabase, no se leyó información de intérpretes y no se rotaron credenciales.

La prueba `src/app/api/admin/roleplays/__tests__/bulk-postgres.integration.test.ts` llama al mismo servicio transaccional de la ruta y se ejecutó con PostgreSQL 16.16 sintético. Cinco cohortes probaron tres publicaciones concurrentes con conjuntos parcialmente superpuestos, retry repetido, cero sesiones y accesos duplicados, elegibilidad rechazada/rehabilitada, rollback inducido y aislamiento entre un ID candidato y otro intérprete con igual número. Resultado 1/1 suite PASS, con tres llamadas concurrentes por repetición. Las suites de ruta y publisher pasaron 111/111. La instancia fue `127.0.0.1:55439`, base aleatoria local, sin volumen persistente. Se eliminó el contenedor exacto y se confirmó que el puerto quedó cerrado.

### Worker

Se conserva la evidencia anterior de `verify-roleplay-audio-worker-lease-postgres.ts` contra PostgreSQL real en runner Node/Linux. El código del worker no cambió en estos commits. La imagen final compila FFmpeg y su prueba de build confirma el rechazo por variables ausentes. El verificador exacto de runtime de imagen está restringido deliberadamente a GitHub-hosted CI y no se ejecutó localmente. Crash/recovery de la imagen final sigue pendiente.

### Autenticación y autorización #384

La matriz estática previa permanece parcial. `api-auth.bearer-precedence.test.ts` conserva 7/7. Playwright local contra el frontend final pasó 4/4 entre VersionGuard y los límites anónimos de roleplay. Esto no ejercita login/logout autenticado. Auth.js y Supabase Auth E2E, recuperación de acceso, cuentas deshabilitadas, revocación, roles autenticados, ownership y flujos calendario/roleplay/Audio Studio/QA/Quick Log quedan **BLOCKED** porque no hay proveedores aislados con credenciales sintéticas disponibles. No se usaron proveedores productivos ni se introdujeron bypasses.

### Finanzas

Se reutiliza la evidencia previa de #634 y #643. La verificación staged de idempotencia, RLS, constraints y rollback pasó en PostgreSQL descartable. La conciliación de liquidación concurrente pasó contra PostgreSQL real con el fixture sintético. La clave durable de Quick Log y los escritores dependientes siguen sin activarse. `addManualCall` conserva la política vigente mientras falta decisión formal. No se tocaron bases reales ni registros liquidados.

### Gates y límites observados

- `npx prisma validate`, TypeScript general, `npm run typecheck:scripts`, lint y `npm run build` pasaron antes del cambio Python-only final. La imagen frontend final recompiló el candidato exacto y pasó type/lint Next, 55 páginas y comprobación del conjunto de Server Actions. Lint conserva siete warnings existentes.
- `npm audit --audit-level=high` pasó con cero vulnerabilidades para el lockfile principal y el de API. Se generaron SBOM CycloneDX de dependencias en almacenamiento local privado. No cubren paquetes Alpine/Debian del sistema. No hay escáner offline de imágenes instalado.
- La suite Vitest completa no produjo resumen después de más de 15 minutos y se interrumpió. Antes de detenerla reportó fallos en seis suites no modificadas de FFmpeg/exportación/navegación, con al menos 15 tests fallidos observados. No se marca el gate como PASS ni se atribuyen esos fallos a este cambio sin una reproducción aislada. La prueba bulk, suites focales y E2E local sí pasaron.
- Los tres Dockerfiles se construyeron localmente para este SHA. API `/health`, `/ready` y `/api/version` pasaron con PostgreSQL sintético. Frontend `/api/health`, `/api/version` y `/login` pasaron. No se pudo correr el verificador exacto de imagen worker fuera de su gate GitHub-hosted.
- El escaneo encontró un JWT estático con claim `service_role` en el archivo preexistente `scripts/check_schema.py`. El commit `8d55983c0` lo retiró del árbol. No se ha comprobado si sigue vigente. Tratarlo como potencialmente comprometido y requerir rotación coordinada del propietario. No se rotó durante este ciclo.
- NO_GO continúa por secretos, Auto Deploy externo, identidad productiva de contenedores, escaneo runtime, respaldo/restauración independiente, S21/S22/S23, enforcement del ruleset y autorización operativa. No hay staging aislado ni smoke productivo.

Bundles locales sanitizados y prueba independiente se registran en el handoff. No se publican paquetes ni sus contenidos.

## Continuación 2026-12-28

Se retomó el worktree `codex/recovery-certification-20261227` desde `541dd5f86e62203f9dbd32ce22add2fe8767da18`, limpio. No se recreó ni publicó el worktree.

### Administración de ramas

El supervisor confirmó `main` en `b806cbd91912e715eb9b7d0f2cd694847e0c9fac` y ruleset `30569680 — Interpretes RD - Main protection`, con revisión, checks estrictos y protecciones. Esta es evidencia de configuración, no de enforcement efectivo. El HEAD local sigue sin aparecer en GitHub con 422 y no se considera defecto. No se fusionó main ni se hizo push.

### Autorización e identidad

Se enumeraron 67 Route Handlers y 50 módulos de Server Actions. Se añadieron las pruebas de precedencia para Bearer expirado junto a cookie admin y candidato Bearer junto a cookie admin. `src/lib/api-auth.bearer-precedence.test.ts` pasó 7/7. La matriz de familias, credenciales, rol, ownership, cache y huecos está en `AUTH-IDENTITY-CERTIFICATION-2026-12-28.md`.

Commits nuevos de esta continuación, `98428cb80` para harness PostgreSQL y verificación de concurrencia, `69ebc3d85` para credenciales mixtas y el commit actual de documentación. Se recrearon sólo estos commits inéditos con identidad Git genérica para evitar correo personal en el respaldo local. Los commits previos preservados no se modificaron. No se publicó ninguno.

Hallazgos que mantienen #384 y #679 abiertas:

- `RbacUser` no tiene estado canónico de desactivación. No se agregaron campos ni migraciones.
- `DELETE /api/v1/users/:id` realiza borrado físico y la relación de titular de `VaultAccount` usa `onDelete: Cascade`. No se invocó.
- La baja existente por Server Action coordina Supabase Auth y `UserProfile` en pasos separados, con un posible resultado parcial. No se invocó.
- La matriz exhaustiva por handler y exportación, las pruebas de ownership en cada dominio y la auditoría completa de Cache-Control/Vary siguen pendientes.

### PostgreSQL y verificaciones ejecutadas

Se creó un contenedor temporal de PostgreSQL 16.16 desde la imagen digest-pinned, con sufijo de ejecución, sin volumen persistente y puerto publicado sólo a `127.0.0.1:55435`. El servicio desconocido del puerto anterior no se tocó. El contenedor se validó por ID, etiqueta, base y puerto antes de usarlo.

Se extendió el guard de `scripts/roleplay-creation-ci-target.mjs` para aceptar puerto alternativo explícito y una base con formato local aleatorio. Se mantienen loopback estricto, usuario, base autorizada, query allowlist y rechazo de destinos/overrides. Los procesos hijos del verificador de leases propagan el target aislado.

- `node --test scripts/ci/verify-staged-idempotency.test.mjs` pasó 11/11.
- `verify-roleplay-creation-ledger-postgres.ts` pasó con base aleatoria, real Prisma y replays/rollback.
- `verify-roleplay-audio-worker-lease-postgres.ts` pasó en runner Linux aislado con PostgreSQL real. Se verificaron FFmpeg sintético, pérdida de ACK, backoff, fencing, sweeps concurrentes, outbox, notificaciones y recuperación SIGTERM/SIGKILL.
- `verify-call-submission-idempotency-migration.ts` pasó en PostgreSQL real tras `prisma db push` exclusivamente a la base aleatoria. Probó catalog roundtrip, ownership, RLS, constraints y rollback. Los DDL siguen staged y los writers productivos no cambiaron.
- Se añadió `verify-reconcile-settlement-race-postgres.ts` y se conectó al workflow aislado. En la base aleatoria se mantuvo una fila bloqueada, la reconciliación llegó al UPDATE bajo aislamiento serializable y una transacción concurrente la liquidó. PostgreSQL rechazó la escritura stale con conflicto serializable. La fila persistió `isSettled=true` y `verifiedMinutes=7`. El fixture sintético se limpió.
- El primer intento con `prisma db push` incluyó parámetros de URI que Prisma 7 interpretó mal. Se repitió sin query, en el mismo contenedor verificado, y completó. Ninguna instancia externa fue usada.
- El build local pasó 55 páginas con autenticación fail-closed por ausencia de AUTH_SECRET. `npm run lint` pasó con 7 warnings preexistentes. `npm run typecheck:scripts` pasó. Cinco suites relacionadas pasaron 109/109, incluida la suite de precedencia 7/7. El suite Node staged pasó 11/11.

El verificador exacto de imagen compilada `scripts/ci/verify-worker-runtime-isolated.mjs` y su workflow aún no se ejecutaron. El lease PostgreSQL real es evidencia fuerte de lógica y señales, pero no sustituye el worker de imagen final. La suite real de concurrencia de asignación bulk también sigue pendiente.

### #634, política contable y #643

El guard para el verificador de llamada staged ahora se reutiliza en lugar de entregar un URI crudo a `pg`. El estado de despliegue sigue sin migración productiva ni writers activados. La propuesta para `addManualCall` está en `ADD-MANUAL-CALL-ACCOUNTING-POLICY-2026-12-28.md`. Se preserva su comportamiento hasta decisión contable. La evidencia previa de #643 sigue siendo 29/29 y la reconciliación concurrente con Postgres real no se ejecutó en esta continuación.

### Gates

Estado NO_GO. S21, S22, S23, rotación real, Auto Deploy externo, identidad de imágenes en ejecución, escaneo runtime, backup/restauración y enforcement efectivo del ruleset permanecen bloqueados. No hay deploy ni smoke test productivo. Sigue pendiente preparar y verificar un bundle Git local después de cerrar los commits de esta continuación.
