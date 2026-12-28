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
| Studio handoff e importación concurrente | `aa572e049cdafb2c8df3a2babd8500926037b91d` | PASS, 40/40 pruebas | Local: `assignment-handoff.test.ts` y `NewRoleplayForm.import-race.test.tsx`. El PR #1765 está divergente, así que esto no certifica su head. |
| CI del PR #1765 | `642d2fe88c585f03ac0e174bfafefdf88f20632a` | FAIL | `gh pr checks 1765`: job `Validate & Test` falla en `Run isolated end-to-end tests`. Prisma/TypeScript/ESLint, Unit tests and local Chromium E2E y chromium-profile pasan. Deploys skipped según congelamiento. |
| Prisma validate | mismo SHA | PASS | Esquema válido. |
| TypeScript | mismo SHA | PASS | Ejecutado después de `npx prisma generate`. La primera ejecución previa a generar el cliente produjo tipos faltantes esperados por instalación con scripts ignorados. |
| Typecheck de auditoría y scripts | mismo SHA | PASS | `npm run typecheck:audit`, `npm run typecheck:scripts`. |
| Lint | mismo SHA | PASS con 7 warnings | Sin errores. Warnings en Audio Studio, reproducción de biblioteca y NotificationBell. |
| Build Next.js | mismo SHA | PASS | Compilación, tipos, páginas estáticas y trazas finalizaron. AUTH_SECRET ausente en entorno local y el código reportó fail-closed. |
| PostgreSQL real de producción | no aplica | BLOCKED | Sin prueba de conexión runtime actual por componente. |
| Backup/restore real | no aplica | BLOCKED | Solo ensayos sintéticos previos. |
| Escaneo final de imágenes | no aplica | BLOCKED | No hay digests actuales correlacionados ni reporte íntegro disponible. |

No se modificó código de aplicación. Las únicas modificaciones son documentos de continuidad.
