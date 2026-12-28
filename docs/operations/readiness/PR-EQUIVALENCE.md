# Equivalencia funcional y prioridades pendientes

Fecha de auditoría: 2026-12-28. Rama local `codex/recovery-certification-20261227`. Base de esta continuación `3cd52214d`.

Estado remoto releído el 2026-12-28 mediante GitHub: #1765 está `open`, `merged=false`, head `642d2fe88c585f03ac0e174bfafefdf88f20632a`; #1693 está `open`, `merged=false`, head `1cf055a2955e30ee4bb44c4fdc4a666a51f13b17`. No se escribieron refs, PR, revisiones ni comentarios remotos.

## PR #1765 — transferencia de Audio Studio

El head remoto auditado fue `642d2fe88c585f03ac0e174bfafefdf88f20632a`. Los cuatro archivos priorizados tienen blobs distintos frente al candidato, por lo que la similitud de código no se usó como prueba de equivalencia.

| Garantía | Estado en el candidato | Evidencia |
|---|---|---|
| Identidad exacta antes y después de validación asíncrona | Incorporada en esta rama | `captureStudioHandoffConsumption` captura el objeto pendiente y solo consume si sigue siendo la misma entrada. |
| Token, tipo, referencias `File` y orden | Incorporada | Coincidencia estricta de token/tipo, longitud, referencia y posición en `assignment-handoff.ts`. |
| Reserva y propiedad | Incorporada | La misma referencia de `RecoveryLease` debe seguir asociada; se transfiere una vez y se retira el listener `pagehide`. `claimVerifiedRecovery` mantiene la reserva bajo propiedad del formulario y valida el respaldo protegido. |
| Tema editorial | Incorporada | Se compara el tema/subtema capturado antes de consumir y se transfiere el snapshot capturado. |
| Expiración | Incorporada | TTL comprobado al capturar y al consumir. La caducidad libera el lease pendiente. |
| Reemplazo durante validación, incluso con token reutilizado | Defecto reproducido y corregido | El test nuevo fallaba antes: el ZIP anterior se aceptaba y borraba el nuevo handoff con el mismo token. Después, rechaza el ZIP anterior y conserva el reemplazo. |
| Consumo único | Incorporada | La segunda llamada al closure de consumo devuelve `null`. |
| Previews y cleanup parcial | Incorporada | Los previews se crean antes del consumo; una excepción posterior revoca los URLs creados y conserva borrador/paquete. |
| Cambio de ruta durante importación | Ya incorporada en el candidato | `importRevision`, invalidación de la importación pendiente y limpieza de recursos al desmontar. Cobertura existente en `NewRoleplayForm.blob-cleanup.test.tsx`. |
| ZIP y WAV local | Incorporada | El consumidor valida el tipo recibido y se usa para ambos flujos de importación. |

Pruebas relevantes:

- `npx vitest run src/lib/roleplay-studio/assignment-handoff.test.ts src/app/admin/roleplays/new/NewRoleplayForm.import-race.test.tsx src/app/admin/roleplays/new/NewRoleplayForm.blob-cleanup.test.tsx src/app/admin/roleplays/new/NewRoleplayForm.preview-commit.test.tsx` — 54/54.
- La regresión de token reutilizado fue comprobada antes del parche y falló en la aceptación del paquete anterior.

Conclusión: el PR remoto tenía una garantía adicional ausente en el candidato y ya quedó incorporada mediante una implementación puntual. El PR permanece sin fusionar, sin cambios remotos y sin cierre solicitado.

## PR #1693 — transiciones del escritorio inmersivo

El head histórico auditado fue `1cf055a2955e30ee4bb44c4fdc4a666a51f13b17`. Su test esperaba una etiqueta de descarte mientras el handler solo cambiaba `immersiveMode`. La navegación efectiva conserva el estado de edición.

| Garantía | Estado en el candidato | Evidencia |
|---|---|---|
| Edición/finalización coherentes | Incorporada | Las pestañas cambian presentación dentro de `RoleplayStudioPage`; el estado de segmentos y reproductor permanece montado. |
| Selección y confirmaciones | Incorporada | La prueba conserva el perfil confirmado y el contador al ir a finalización y volver. |
| Cambios sin guardar | Incorporada | El borrador editado permanece visible después de ambos cambios y de salir del modo inmersivo. No hay descarte en esta operación. |
| Bloqueo durante operaciones críticas | Incorporada en esta rama | La misma condición de bloqueo contempla recuperación, importación, análisis, guardado y metadatos. Los tres controles del header quedan deshabilitados y el handler vuelve a comprobar el bloqueo. |
| Audio y preescuchas | Incorporada en esta rama | Ir a edición/finalización o salir detiene preescucha simple y por pares y pausa el reproductor principal. Chromium verificó que un WAV que estaba reproduciéndose queda pausado. |
| Retorno desde finalización | Incorporada | La pestaña de edición vuelve al editor sin desmontar el reproductor ni perder su estado. |
| Salida y foco | Incorporada | El texto es «Salir del escritorio». El handler solo sale del modo inmersivo y conserva el borrador. El foco vuelve a «Abrir escritorio de edición». |
| Layout/teclado y excepciones cliente | Incorporada y probada localmente | Chromium real a 390, 768 y 1280 px, secuencia Shift+Tab/Tab, comprobación de overflow y cero `pageerror`. |

Evidencia de navegador:

- `npx playwright test --config benchmarks/audio-studio/playwright.config.ts editor.spec.ts -g "immersive workspace navigation"` — 3/3.
- `npx playwright test --config benchmarks/audio-studio/playwright.config.ts editor.spec.ts` — 35/35. Incluye importación local, transferencia, recuperación al expirar o recargar, consentimiento y guardas de interrupción.
- Las capturas son artefactos ignorados de Playwright en `test-results/audio-studio-benchmark/`, con archivos sintéticos.

Conclusión: los comportamientos que faltaban quedaron en el candidato con tests de componente y Chromium. El fixture usa el componente real pero no certifica login, permisos, DashboardShell, Supabase ni una sesión autenticada del portal. El PR antiguo permanece sin fusionar, modificación remota ni cierre solicitado.

## Clasificación de las siete advertencias de lint

`npm run lint` terminó sin errores con siete warnings existentes. No se desactivaron reglas.

| Archivo/símbolo | Tipo | Riesgo funcional | Clasificación y decisión |
|---|---|---|---|
| `src/app/admin/roleplays/library/[sourceSessionId]/LibraryPlaybackGroup.tsx:110` | Hooks/ref en cleanup | Bajo | El cleanup invalida intentos pendientes y cancela audio. Usa intencionalmente el objeto ref mutable del componente; no se observó una referencia reemplazable que deje vivo un intento. Mantenibilidad, sin cambio. |
| `src/app/admin/roleplays/studio/StudioConsecutivePreview.tsx:118` | Hooks/ref en cleanup | Bajo | Captura el elemento de audio y consulta el ref actual para pausar solo el elemento antiguo si fue reemplazado. Esa comparación es parte de la limpieza. Mantenibilidad, sin cambio. |
| `src/app/admin/roleplays/studio/page.tsx:372,378` | Dependencias de efectos | Bajo | Los efectos consumen solicitudes puntuales de foco (`invalidExportTurn`/`reviewFocusRequest`) y leen el modo en la renderización que procesa la solicitud. No se encontró una operación persistente que dependa de cambios posteriores de `focusMode`. Mantenibilidad, sin cambio. |
| `src/app/admin/roleplays/studio/page.tsx:2532` | Dependencia `stopPreview` | Bajo | `stopPreview` es `useCallback` estable sin dependencias. El efecto invalida la preescucha según estado observado. Advertencia de completitud del array, sin defecto reproducido. |
| `src/app/admin/roleplays/studio/page.tsx:2789` | Efecto sin dependencias | Bajo | El efecto consume `pendingCueAdvance.current = null` antes de actualizar página/foco/reproducción. Esa referencia de un solo uso evita una repetición infinita. Revisión/mantenibilidad, sin cambio. |
| `src/components/NotificationBell.tsx:259` | Accesibilidad | Bajo | `aria-description` comunica el conteo; el panel abierto también muestra la misma descripción. El linter del repositorio no admite este atributo para el rol button. No se cambió el patrón global de accesibilidad fuera del alcance. |

No se ocultaron errores ni se convirtió el objetivo en cero warnings. La prueba/lint/build del cambio conserva estas siete observaciones para una revisión dedicada.

## Continuidad de prioridades P1/P2

Contraste de la lista solicitada con el tracker abierto #625 y el código del candidato. «Parcial» significa que existe una parte del flujo, no que producción esté certificada.

| Prioridad | Incidencia(s) abiertas | Código/evidencia actual | Estado y siguiente trabajo seguro |
|---|---|---|---|
| Autorización e aislamiento entre usuarios | #384, #340, #679 | El mapa estático encontró 67 rutas HTTP, con guardas visibles en 64; las otras tres son NextAuth, health y version. De 56 módulos Server Action, 55 tenían marcadores visibles de identidad/rol. El módulo restante `src/app/actions/calendar.ts` recibía IDs arbitrarios y exponía un tablero global sin autorización. | Parcial, con un defecto reproducido y corregido en `35bd67c85`: `getInterpreterCommitment`/`getMonthlyProgress` requieren ownership y `getComplianceBoard` exige admin. Regresión 4/4. Los escaneos estáticos no sustituyen auditoría de rutas ni certifican los proveedores heredados. Siguiente trabajo local: revisar asignación masiva y carrera de elegibilidad; después seguir con la cobertura de rutas restante. |
| Asignación masiva a candidatos elegibles | #257 como caso de publicación; no se encontró un issue abierto dedicado a la capacidad general | `roleplay-assignment-ownership.ts`, `/api/admin/roleplays/eligibility`, transacción del POST de roleplays y `bulk-preflight.test.ts`. La ruta revalida bajo advisory locks ordenados y vuelve a comprobar candidatura/sesión en la transacción. | Núcleo implementado. Preflight, creación y elegibilidad pasaron 142/142. El índice parcial de candidatos activos y el lock común con asignación individual están presentes. No se reprodujo defecto. Queda pendiente la carrera de PostgreSQL real, separada del mock de transacción. No inventar otro endpoint. |
| Persistencia y recuperación de trabajos de audio | #272 | Modelo Prisma `RoleplayAudioJob`, lease `FOR UPDATE SKIP LOCKED`, heartbeat, fencing por `lockedBy`, backoff/agotamiento y script CI `verify-roleplay-audio-worker-lease-postgres.ts` con ejercicio de crash/recovery. | Parcial. Tres suites unitarias de lease, heartbeat y polling pasaron 24/24. El verificador PostgreSQL real no se ejecutó aquí: requiere `localhost:5432/interpreters_e2e` desechable, mientras el puerto está ocupado por un servicio no identificado como fixture para esta corrida. No se usó ni modificó. Falta validar integración en un target desechable y continuidad runtime. El código original exportado de Google AI Studio no está disponible según el issue. No declarar port completo. |
| Idempotencia de llamadas y Quick Log | #634 | `endCall`, Quick Log Server Action y `/api/v1/calls/manual` transaccionan `CallSession`, producción y `CallProductionEntry`; la PK del ledger es `callSessionId`. Las pruebas de esas rutas y de validación/error pasaron 56/56. `POST /api/calls/sync` permanece 409. `addManualCall` admin solo inserta `CallSession`, tal como el issue registra. | Parcial. Falta clave idempotente persistente entre requests distintos. La PK del ledger no evita dos sesiones por doble envío. No conecté el contrato/DDL staged. Para `addManualCall`, determinar si debe afectar producción antes de cambiarlo. Consultar y reparar histórico requiere read-only aprobado, backup y política contable. |
| Conciliación/protección de nómina liquidada | #643, #339 | `/api/reconcile` delega a `reconcileProductionMinutes`; operación transaccional y condicional protege `isSettled` y nómina bloqueada. Evidencia previa local 29/29. | Corrección de código incorporada. La reconciliación histórica read-only de #339 y validación runtime permanecen pendientes. No escribir datos financieros. |
| Evaluaciones QA y revisiones concurrentes | #337, #497 | `normalizeQaV1Points` convierte contribuciones v1 con decimal entero, el POST vuelve a leer el total después de triggers y P2002 queda en 409. PATCH/DELETE bloquean fila y rechazan el flujo genérico para QA roleplay. La cola actual usa `ProductionLog.qaScore IS NULL` con keyset. | Parcial/actualizado. Fórmula, POST/PATCH, colas y legacy contract pasan 86/86. No se reprodujo defecto. El contrato real del trigger/escalas no se comprobó en producción y se conserva la ruta legacy deprecada hasta que se migren consumidores. |
| Baja de acceso y preservación histórica | #679, #344 | `deleteUserAccess` revoca Auth antes de borrar y se detiene ante identidad RBAC incierta. `deleteInterpreterDatabaseRecords` bloquea hard-delete si existe historial; acciones reportan `PARTIAL_FAILURE` para efectos externos no confirmados. | Parcial. Tres suites pasan 44/44. No se implementó desactivación coordinada Supabase/Auth.js: falta política de retención, estado canónico y tratamiento de identidad histórica. Sin cambio destructivo. |
| Menú administrativo e Intérpretes en vivo | Sin issue abierto equivalente encontrado en tracker #625 o búsqueda de título | `Sidebar.tsx` agrupa 24 rutas en 9 secciones y búsqueda con alias; `LiveRosterPanel` usa `usePresenceFeed`, y `/api/presence/roster` aplica guard admin y respuesta no-cache. | P2 revisado. Menú, navegación y roster pasan 10/10. No se encontró defecto reproducible. La prueba incluyó helper de menú y API, no una sesión de navegador autenticada. |

## Hallazgo #384 — calendario de intérprete

La inspección de las 56 acciones Server Action aisló `calendar.ts` como el único módulo sin una guarda visible. Las llamadas desde la página de calendario y el dashboard no eran una frontera suficiente, porque las Server Actions también pueden invocarse directamente. La ruta `/interpreters/[id]/compliance` además no comprobaba su parámetro, aunque la defensa efectiva se colocó en las acciones.

Se agregó `requireOwnership(await resolveCurrentIdentity(), interpreterId)` a las dos lecturas por intérprete y `requireRole(..., ['admin'])` al tablero global. La prueba `src/app/actions/__tests__/calendar-authorization.test.ts` verifica rechazo anónimo, rechazo cruzado y rechazo de intérprete para el tablero, y que Prisma no se consulta antes de autorizar. Resultado 4/4. No se consultó ni modificó información productiva.

El inventario previo de API conserva límites: 67 rutas fueron escaneadas por marcadores de guardas, no todas fueron ejecutadas con credenciales mixtas. La auditoría #384 queda parcialmente abierta hasta revisar comportamientos heredados y ampliar pruebas negativas donde proceda.

Próxima tarea ejecutable sin acceso productivo: completar el mapa de autorización #384 con pruebas de credenciales mixtas sobre las rutas API y Server Actions aún no recorridas por comportamiento. Las restantes tareas deben conservar su estado parcial: integración real de worker y carrera bulk, idempotencia durable de llamadas, política admin, runtime de QA y desactivación histórica. No cambiar esquema ni correr consultas productivas sin gates operativos.

## Harness standalone

Se conserva la preparación local que copia los assets estáticos necesarios a la salida standalone durante E2E. No se cambió Dockerfile, build tracing ni empaquetado de producción: la evidencia actual solo demuestra una precondición del servidor de pruebas local, mientras la identidad del runtime y el proceso de deploy siguen en NO_GO. Revaluar como mejora del harness cuando se ajuste su runner, no como corrección funcional de la app.
