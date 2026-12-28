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

Se creó esta carpeta de continuidad con matriz de issues, registro de riesgos, gates, evidencia y handoff. Se confirmó que #643 ya está corregido en el candidato. Se ejecutaron 29 pruebas de conciliación de nómina, 7 pruebas sintéticas de transferencia legacy, Prisma validate, Prisma generate, TypeScript, typecheck de scripts/auditoría, lint y build. Todos completaron correctamente salvo que el primer TypeScript anterior a Prisma generate dio falsos errores de tipos generados. Lint y build reportaron siete warnings existentes. No hubo cambios de código. En esta continuación, las pruebas locales de handoff/import-race de Studio pasaron 40/40 en la base. El PR #1765 sigue abierto, detrás de `main`, y su job `Run isolated end-to-end tests` falla en el head `642d2fe`. Las pruebas locales ejecutadas sobre la base no certifican el head divergente.

## Bloqueos

- Auto Deploy efectivo, triggers externos, identidad del contenedor, digest, health, capacidad del host y rollback no acreditados.
- Rotación coordinada requiere dueño operativo y continuidad de Auth, DB y datos cifrados.
- Respaldos reales y restauración independiente pendientes.
- S21 original no localizado. Hash esperado no verificado.
- S22 no acreditado. S23 pendiente.
- Informes detallados de vulnerabilidades no están disponibles en el repositorio ni en la integración consultada.

## Próxima acción

Investigar el fallo de E2E de PR #1765 y reconciliar su rama divergente con `main`. Sus checks separados de Prisma/TypeScript/ESLint y unit/Chromium pasan, pero falla `Run isolated end-to-end tests`. No confundirlo con `rehearseLegacyAudioTransfer`, un alcance distinto. Mantener acciones productivas congeladas.
