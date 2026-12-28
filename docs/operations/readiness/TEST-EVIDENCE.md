# Evidencia de pruebas

Actualizada: 2026-12-28 UTC.

| Alcance | SHA | Resultado | Vigencia/limitación |
|---|---|---|---|
| Audio Studio performance aislado | `aa572e049cdafb2c8df3a2babd8500926037b91d` | PASS | Workflow GitHub #52022622379. |
| Static Quality independiente | `aa572e049cdafb2c8df3a2babd8500926037b91d` | PASS | Workflow #52022622401. |
| Unit y Browser E2E aislado | `aa572e049cdafb2c8df3a2babd8500926037b91d` | PASS | Workflow #52022622402. |
| CI/CD Pipeline | `aa572e049cdafb2c8df3a2babd8500926037b91d` | PASS | Workflow #52022622416. No implica deploy. |
| Nómina `/api/reconcile` y servicio transaccional | `aa572e049cdafb2c8df3a2babd8500926037b91d` | PASS, 29/29 pruebas | Ejecutado localmente: `src/app/api/reconcile/__tests__/route.test.ts` y `src/lib/payroll/reconcile-production-minutes.test.ts`. |
| Transferencia de audio legacy aislada | mismo SHA | PASS, 7/7 pruebas | `src/lib/roleplay/legacy-audio-one-shot-transfer.test.ts`. Rehearsal con puertos sintéticos, no adaptador productivo. |
| Studio handoff e importación concurrente | commit `c86eb9f26` | PASS, 54/54 pruebas | `assignment-handoff.test.ts`, `NewRoleplayForm.import-race.test.tsx`, `NewRoleplayForm.blob-cleanup.test.tsx` y `NewRoleplayForm.preview-commit.test.tsx`. Incluye carrera de paquete reemplazado con token reutilizado y liberación de preview parcial. El PR #1765 está divergente, así que esto no certifica su head. |
| CI del PR #1765 | `642d2fe88c585f03ac0e174bfafefdf88f20632a` | FAIL | `gh pr checks 1765`: job `Validate & Test` falla en `Run isolated end-to-end tests`. Prisma/TypeScript/ESLint, Unit tests and local Chromium E2E y chromium-profile pasan. Deploys skipped según congelamiento. |
| Reclutamiento service | `aa572e0` | PASS, 89/89 pruebas | `src/app/actions/__tests__/recruitment.test.ts`, incluye trim/lowercase, fallos de provisionamiento, ownership, retry acotado, agotamiento y efectos secundarios únicos. |
| Reclutamiento E2E en PostgreSQL efímero | `aa572e0` + diff E2E local | PASS, archivo 3/3; carreras repetidas 6/6 | PostgreSQL descartable. Dos y tres navegadores simultáneos con mayúsculas/espacios. Cada carrera verificó exactamente 1 candidato, 1 postulación y 1 evento `APPLICATION_CREATED`. El navegador independiente recibió el flujo seguro sin cookie de ownership. Se detuvo el contenedor. El primer intento falló por assets estáticos ausentes del standalone local. Se corrigió el harness y las ejecuciones siguientes pasaron. |
| PR #1693 CI histórica | `1cf055a2955e30ee4bb44c4fdc4a666a51f13b17` | FAIL, causa común confirmada | Unit and Browser E2E falla 1 de 5,851 tests y CI/CD Pipeline falla la misma prueba. Error: no encuentra el botón accesible `Cerrar sin guardar`. El header de ese head etiqueta la salida como `Salir del escritorio`. |
| Audio Studio actual, prueba focal | commit `13ae40b28` | PASS, 72/72 | `speaker-review.test.tsx`, con preservación de media/ediciones, pausa y confirmación a través de finalización. |
| Audio Studio relacionado | commits `c86eb9f26` y `13ae40b28` | PASS, 189/189 | Nueve suites de Studio/handoff/importación incluyendo header bloqueado, recuperación, previews, editor compacto y speaker-review. |
| Escritorio inmersivo en Chromium | commit `13ae40b28` | PASS, 3/3 | `benchmarks/audio-studio/editor.spec.ts`. 390, 768 y 1280 px, teclado, audio real de fixture sintético, selección/confirmación, vuelta/foco y desbordamiento. No es login ni portal autenticado. Capturas en `test-results/audio-studio-benchmark/`. |
| Autorización Server Actions de calendario | commit `35bd67c85` | PASS, 4/4 | `src/app/actions/__tests__/calendar-authorization.test.ts`. Rechaza anónimo, ownership cruzado y rol de intérprete para el tablero global antes de consultas Prisma. |
| Asignación masiva y elegibilidad de candidatos | commit `829ee23ff` (código bajo prueba `35bd67c85`) | PASS, 142/142 | `bulk-preflight.test.ts`, `eligibility/route.test.ts` y `api/admin/roleplays/__tests__/route.test.ts`. Revisa preflight, locks simulados, revalidación de candidatos y creación; no prueba contención concurrente con PostgreSQL real. |
| Audio worker lease/heartbeat/polling | commit `829ee23ff` (código sin cambios desde `35bd67c85`) | PASS, 24/24 | Tres suites unitarias. El verificador PostgreSQL `scripts/verify-roleplay-audio-worker-lease-postgres.ts` está conectado al job de CI, pero no se volvió a ejecutar localmente porque su target protegido exige `localhost:5432/interpreters_e2e`, puerto ocupado por un servicio no identificado como desechable. |
| Quick Log, llamada terminada y alta manual admin | commit `829ee23ff` (código sin cambios desde `35bd67c85`) | PASS, 56/56 | `quick-log-ledger.test.ts`, `api/v1/calls/manual/route.test.ts`, `admin-manual-call-validation.test.ts`, `calls-error-redaction.test.ts`, `calls-production-ledger.test.ts`. Mock tests only. No se afirma idempotencia persistente frente a requests distintos ni decisión contable para `addManualCall`. |
| QA, revisiones y colas | commit `829ee23ff` (código sin cambios desde `35bd67c85`) | PASS, 86/86 | Seis suites de API QA v1, PATCH/DELETE, colas legacy/nueva y contrato de puntuación. Mock tests; no valida trigger/esquema de producción. |
| Baja/historial | commit `829ee23ff` (código sin cambios desde `35bd67c85`) | PASS, 44/44 | `admin-users.security.test.ts`, `interpreters.delete.test.ts`, `delete-interpreter.test.ts`. Sin efectos externos ni borrados reales. |
| Menú/roster administrativo | commit `829ee23ff` (código sin cambios desde `35bd67c85`) | PASS, 10/10 | `admin-menu-search.test.ts`, `live-navigation.test.ts`, `/api/presence/roster` route tests. No portal/browser autenticado. |
| Prisma validate | mismo SHA | PASS | Esquema válido. |
| TypeScript | mismo SHA | PASS | Ejecutado después de `npx prisma generate`. La primera ejecución previa a generar el cliente produjo tipos faltantes esperados por instalación con scripts ignorados. |
| Typecheck de auditoría y scripts | mismo SHA | PASS | `npm run typecheck:audit`, `npm run typecheck:scripts`. |
| Lint | commit `35bd67c85` y árbol completo antes de docs | PASS con 7 warnings | `npm run lint`; sin errores. Warnings preexistentes en dos cleanups de audio, dos efectos de foco, preview de límites, avance de subtítulo y `aria-description` de NotificationBell. Revisados, no asociados con estos cambios. |
| Build Next.js | commit `35bd67c85` | PASS | `npm run build`; Prisma 7.10.1, Next.js 15.5.29, tipos, 55 páginas y trazas. AUTH_SECRET ausente en entorno local y la autenticación quedó fail-closed. |
| PostgreSQL real de producción | no aplica | BLOCKED | Sin prueba de conexión runtime actual por componente. |
| Backup/restore real | no aplica | BLOCKED | Solo ensayos sintéticos previos. |
| Escaneo final de imágenes | no aplica | BLOCKED | No hay digests actuales correlacionados ni reporte íntegro disponible. |

Versiones de la sesión: Node `v22.20.0`, npm `11.14.1`, Playwright `1.64.1`, Vitest `5.1.0`, Next.js `15.5.29`, Prisma `7.10.1`. Commits de aplicación locales independientes: `c86eb9f26`, `13ae40b28`, `35bd67c85`. `git diff --check` pasó antes de commits. Los documentos de continuidad todavía se actualizan después del último build, por lo que los gates de aplicación corresponden al SHA `35bd67c85`; no hubo cambios de aplicación posteriores.
