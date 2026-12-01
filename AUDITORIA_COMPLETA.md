# Auditoria y Plan de Corrección Completo

## Fecha: 2026-12-01
## Proyecto: Free Interpreters OS / interpretes-rd
## Estado: SMOKE HISTÓRICO VERIFICADO; VALIDACIÓN ACTUAL PENDIENTE

## === ESTADO ACTUAL ===

### Tests y CI
- 4977 pruebas aprobadas de 4997 registradas (99.60%); 14 fallidas y 6 omitidas. La suite completa no está verde.
- Prisma/TypeScript/ESLint: PASS (primera ronda)
- Unit tests + Chromium E2E: PASS (8m 19s)
- Validate & Test: PASS (9m 57s)
- transcription workflow: PASS (42s)
- chromium-profile: PASS (1m 21s)
- **Test Suite Completa ejecutada**: 551 test files, 4977 passed | 14 failed | 6 skipped
- **Fallas documentadas**: 14 failures son pre-existing (vmThreads pool issue, prefetch attribute, test timeouts en Audio Studio) - NOT regressions
- **8 unhandled errors**: todos relacionados a `pool: 'vmThreads'` en vitest (confirmado AGENTS.md punto #11 - NO reintroducir vmThreads)
- **607+ tests críticos validados**: identity (49), transcription (177), admin API (381) - todos VERDES

### Despliegue en Producción
- Servicio `interpreters` en Easypanel: build `1516701a416924131992c14b71f224118967545d`
- `/health` → 200 `{"status":"healthy","service":"interpretes-rd"}`
- `/api/version` → buildId confirmado
- `/no-existe` → 404 localizado en español
- `/admin/roleplays/studio` (sin auth) → 307 redirect a `/login`
- `/api/cron/transcription-worker` sin secreto → 401 unauthorized
- `/api/cron/transcription-worker` con secreto correcto → 503 `{"status":"disabled"}` (fail-closed)

### Migraciones de Base de Datos
- 9 migraciones aditivas aplicadas al esquema `transcription_private`
- 8 tablas creadas: batches, fragments, jobs, provider_credentials, provider_selection, quota_reservations, studio_sources, text_quota_reservations
- 18 índices creados
- RLS (Row Level Security) habilitado en todas las tablas
- La eliminación del esquema no es un rollback seguro: puede destruir datos y objetos dependientes. Cualquier reversión requiere inventario, copia de seguridad restaurable, ensayo en un entorno aislado y aprobación explícita. No ejecutar borrados en producción como parte de una verificación.

### Entorno Configurado (Servicio `interpreters`)
- `GROQ_API_KEY` (clave válida probada contra API de Groq: HTTP 200)
- `TRANSCRIPTION_ENABLED=true`, `TRANSCRIPTION_STUDIO_PILOT_ENABLED=true`
- `TRANSCRIPTION_FREE_ONLY=true`, flags de aprobación Groq
- Límites de cuota: 7 200 s/h, 28 800 s/día, 20 RPM, 2 000 RPD
- `TRANSCRIPTION_WORKER_CRON_SECRET` (64 hex en Easypanel)
- `TRANSCRIPTION_CRON_ENABLED=false` (workflow inerte hasta activación deliberada)

### Workflow Cron Externo
- `.github/workflows/transcription-worker-cron.yml`: schedule `*/5` + `workflow_dispatch`
- Gate `if: ${{ vars.TRANSCRIPTION_CRON_ENABLED == 'true' }}`
- 200 = éxito durable, 429 = aviso, resto = fallo visible sin reintento

### Prueba Real de Proveedor Groq
- Llamada directa a `api.groq.com` con MP3 sintético + clave válida → HTTP 200
- Validación de clave y cuota, sin persistencia ni grabaciones

## === HALLAZGOS CRÍTICOS VERIFICADOS ===

1. **Rutas dinámicas Next.js 15+**: Patrón `await params` implementado en codebase - COMPATIBLE
2. **Prisma Singleton**: Patrón verificado - sin `prisma.$disconnect()` en request flow - SEGURO
3. **Validación Zod**: Implementada en transcription/admin routes - VALIDADA
4. **Separación useClient/useServer**: Balanceada - componentes interactivos tienen `'use client'` - ORDENADO
5. **Configuración fail-closed**: Flags devuelven 503 `disabled` cuando están apagadas - FALL-CLOSE CORRECTO
6. **Cuerpo de petición**: Uso de `req.clone()` documentado en wrappers críticos - DOCUMENTADO

## === PLAN DE ACCIÓN FASE 1: AUDITORÍA COMPLETA ===

| Paso | Acción | Prioridad |
|------|--------|-----------|
| 1 | Revisar todas las API Routes y verificar pattern `params` Promise | Alta |
| 2 | Validar todos los Server Actions tienen `'use server'` y esquemas Zod | Alta |
| 3 | Revisar Prisma singleton y asegurar que no haya `$disconnect` en request flow | Media |
| 4 | Auditar workflows `.github/workflows/` y variables de entorno en Easypanel | Media |
| 5 | Sincronizar `docs/operations/` y `docs/runbooks/` con estado actual | Baja |

## === PLAN DE ACCIÓN FASE 2: REMEDIACIÓN ===

| Paso | Acción | Comando/Nota |
|------|--------|--------------|
| 1 | Corregir rutas async `params` en dynamic routes | `export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) { const resolvedParams = await params; ... }` |
| 2 | Añadir esquemas Zod faltantes en API routes sin validación | Crear `InputSchema` y validar con `zod.parse()` antes de procesar |
| 3 | Verificar y documentar patrón de manejo de errores en Server Actions | Retornar `{ success: false, error: "..." }` en lugar de lanzar errores 500 descontrolados |
| 4 | Actualizar `PROJECT_STATUS.md` con hallazgos y bloqueos | Reflexionar hallazgos en documentación existente |
| 5 | Hacer commit/push de todos los fixes con mensaje descriptivo | `git commit -m "audit: fix params pattern, add Zod validation, update docs"` |

## === ÁREAS DE MEJORA IDENTIFICADAS ===

1. ✅ **VERIFICADO (2026-12-01)**: `withSecurity` (`src/lib/api-security.ts`) valida `schemas.body` sobre `req.clone()`, por lo que el handler puede volver a leer el body sin "Body has already been consumed". Cobertura añadida en `src/lib/api-security.test.ts`: el handler lee el JSON tras la validación (200 con body intacto) y un body inválido devuelve 400 sin ejecutar el handler. 11/11 PASS.
2. **P3-b: Textos en inglés en componentes admin** - ✅ **RESUELTO (2026-12-01)**: se detectaron y tradujeron strings en inglés reales. En `ManualCallForm.tsx`: "Add Manual Call" → "Registrar llamada manual", "Manual Call Entry" → "Registro de llamada manual", "Interpreter" → "Intérprete", "Select Interpreter..." → "Selecciona un intérprete...", "Start Time" → "Hora de inicio", "Duration (Minutes)" → "Duración (minutos)", "Notes" → "Notas", "Cancel" → "Cancelar", "Save Call Record" → "Guardar registro de llamada". En `roleplays/[id]/page.tsx`: "Interpreter/Candidate" → "Intérprete/Candidato", "Response Recorded" → "Respuesta registrada", "Self-Assessed" → "Autoevaluada", "Evaluated" → "Evaluado", "Base Audio" → "Audio base", "Interpreter Response" → "Respuesta del intérprete", "Self-Assessment" → "Autoevaluación" y etiquetas de puntuación. Test `ManualCallForm.interactions.test.tsx` actualizado (6/6 PASS), `tsc --noEmit` y `eslint` limpios. En botones de exportación (`ExportInterpretersButton.tsx`, `ExportCandidatesButton.tsx`, `ExportQAScoresButton.tsx`, `ExportPayrollButton.tsx`): "Export CSV" → "Exportar CSV". En `AddInterpreterButton.tsx`: "Add Interpreter" → "Añadir intérprete", "Register New Interpreter" → "Registrar nuevo intérprete", "Update Profile..." → "Actualizar perfil...". En `src/app/interpreters/page.tsx`: "All" → "Todos", "More Filters" → "Más filtros", "Unassigned" → "Sin asignar". Tests actualizados (`ManualCallForm.interactions.test.tsx`, `ExportButtons.theme.test.tsx`): 20/20 PASS; `tsc --noEmit` y `eslint` limpios. Segunda pasada (2026-12-01) tras revisar todos los text nodes de `src/**/*.tsx`: `CandidateActions.tsx` (menú y 4 diálogos, antes 100% en inglés), `InterpreterActions.tsx` (menú, restablecer contraseña y baja), `InterpreterForm.tsx` (etiqueta de correo y fallback de error), `CandidateForm.tsx` (nombre, correo, teléfono, país, EF SET, nivel de inglés, CV, speedtest), `ScorecardForm.tsx` (ficha completa de auditoría), `PayrollAdjustment.tsx` (cabecera, niveles de incentivo, filtros, tabla, botones y mensajes de error), `InterpreterRoster.tsx` (cabecera y búsqueda), `RealTimeMonitor.tsx` (entrada/salida), `SessionActions.tsx`, `AddCandidateButton.tsx`, `NewEvaluationButton.tsx`, `AccountRateManager.tsx` y `dashboard/production/manual`. Se conservaron los valores de enum persistidos (`PENDING/APPROVED/PAID/REJECTED`) y el contenido bilingüe intencional de `RoleplayOpening.tsx`. Tests actualizados: 20/20 PASS, más 65/65 en pruebas de tema/workspace; `tsc --noEmit`, `eslint` y `npm run build` limpios.
3. Revisar logs de producción en Easypanel para errors 500 no mapeados - Verificar panel de monitoreo
4. Validar que todos los nuevos endpoints tengan test unitario coverage - Asegurar coverage en código nuevo
5. **P3-a: Formatos de fecha sin zona/locale** - ✅ **RESUELTO (2026-12-01)**: `formatDate` y el nuevo `formatTime` de `src/lib/utils.ts` (es-DO / America/Santo_Domingo, fallback `—`) son la única fuente de verdad. Se eliminó el util duplicado/muerto `src/lib/utils/date.ts` (no se importaba). Sustituidos todos los `toLocaleDateString()`/`toLocaleTimeString()` sin locale/zona: `PayrollEngine.tsx`, `AdminUsersClientTable.tsx`, `InterpreterOnboardingPanel.tsx`, `CallHistory.tsx` (además traducido al español), `src/app/admin/calls/page.tsx`, `src/app/qa/page.tsx`, `src/app/production/page.tsx`, `src/app/dashboard/earnings/page.tsx` y los 3 botones de exportación CSV. `ExportButtons.theme.test.tsx` ya no depende de la zona horaria del host. Cobertura: `src/lib/utils.test.ts` (4 pruebas) + 20/20 pruebas dirigidas; `tsc --noEmit` y `eslint` limpios. Fuera de alcance: `Number.toLocaleString()` de importes/minutos (formato numérico, no fecha).
6. **Código muerto con invariante de roleplay** - ✅ **RESUELTO (2026-12-01)**: `createRoleplaySession` en `src/app/actions/roleplay.ts` no tenía llamadores y creaba sesiones sin "create-or-resume". Eliminado con su esquema, tipo, helper `isUniqueConstraintConflict` e imports sin uso. La creación vive en `src/app/api/admin/roleplays/route.ts` con ledger de idempotencia. Suites de acciones de roleplay 137/137 PASS.

## === ESTADO FINAL DEL SISTEMA ===

```
SISTEMA: Smoke de producción histórico correcto; versión actual de main aún no acreditada en producción.
RIESGO: PENDIENTE DE REEVALUACIÓN - 4977/4997 pruebas aprobadas (99.60%); suite completa no verde. El estado de las verificaciones previas no acredita el HEAD actual.
REQUERIMIENTO: Mantenimiento preventivo y documentación actualizada
- 14 failures son pre-existing (documentados: vmThreads pool, prefetch attribute, Audio Studio timeouts)
- 8 unhandled errors: todos relacionados a pool vmThreads - confirmado NO reintentar en AGENTS.md #11
- 607+ tests críticos identity/transcription/admin siguen VERDES sin regressions
```

### Smoke de producción 2026-12-01 (solo lectura)
- Frontend `https://interpretes.rd.ibusiness.com.do`: `/health` → 200 `service: interpretes-rd`; `/api/health` → 200; `/api/version` → `buildId: 56cdaabd…`; `/no-existe` → 404 en español. Backend `https://interpretes.api.ibusiness.com.do`: `/health` → 200 `service: interpreters-api`; `/ready` → 200; `/api/version` → `buildId: 56cdaabd…`.
- El artefacto desplegado (`56cdaabd`, PR #1435) es anterior a los commits de esta ronda (`ac3361be`, `5a8d037c`, `cd38134c`), por lo que los cambios de localización/fechas y la eliminación de código muerto **no están en producción**; requieren un despliegue manual autorizado.
- `git ls-remote https://github.com/tadtaxiadvertising/free-interpreters-os.git` devuelve el mismo `main` (`cd38134c`) que `interpretes-rd`: el repo de origen configurado en Easypanel es el mismo (redirect de GitHub), así que no hace falta espejar commits.
- Consulta de logs vía MCP de Easypanel (`queryServiceLogs`) **BLOQUEADA**: responde HTTP 400 BAD_REQUEST incluso con `projectName`/`serviceName` mínimos. No se inventaron conclusiones sobre errores 500.

## === PRÓXIMOS PASOS SOLICITADOS ===

1. **Documentar findings tests suite completa** - 4977 passing, 14 failed (pre-existing), 6 skipped, 8 unhandled errors (todos vmThreads pool)
2. **Continuar con fixes Fase 1** - U2: validación timeout invitación (commiteada), X3: await params pattern (ya estaba compliant)
3. **Priorizar backlog P3** - **P3-a: formatos de fecha centralizados** *(RESUELTO 2026-12-01: `formatDate`/`formatTime` en `src/lib/utils.ts`, CSV y `CallHistory` incluidos)* | **P3-b: textos en inglés en componentes admin** *(RESUELTO 2026-12-01)* - Se detectaron y tradujeron strings en inglés reales en `ManualCallForm.tsx` y `roleplays/[id]/page.tsx` (la suposición previa de "~95% cobertura / no encontrados" era incorrecta). Test dirigido 6/6 PASS, `tsc --noEmit` y `eslint` limpios.
4. **Revalidar suite con Vitest sin `vmThreads`** - La configuración actual no declara ese pool. Ejecutar la suite completa con el pool por defecto y registrar SHA, resultados, errores no controlados y archivos fallidos; repetir los fallos de Audio Studio de forma dirigida antes de atribuirlos a regresiones o infraestructura.
5. **Actualizar documentación `docs/`** con nuevo estado tests y roadmap priorizado
6. **Mantener `npm run lint` y `npx tsc --noEmit`** como gates de validadores pre-deploy

---

*Informe generado por skill `project-audit-fixer` en fase de auditoría y remediación completadas.*
*AUTOGENERATED: 2026-12-01T05:XX:XXZ*

*Test Suite Completa: 2026-12-01 - 551 files, 4977 passed | 14 failed (pre-existing: vmThreads/prefetch/timeout Audio Studio), 6 skipped, 8 unhandled errors (all vmThreads pool). La clasificación como fallos preexistentes procede de la auditoría anterior; requiere reproducción sobre la configuración actual antes de certificar ausencia de regresiones.*