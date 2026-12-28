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

## Bloqueos

- Auto Deploy efectivo, triggers externos, identidad del contenedor, digest, health, capacidad del host y rollback no acreditados.
- Rotación coordinada requiere dueño operativo y continuidad de Auth, DB y datos cifrados.
- Respaldos reales y restauración independiente pendientes.
- S21 original no localizado. Hash esperado no verificado.
- S22 no acreditado. S23 pendiente.
- Informes detallados de vulnerabilidades no están disponibles en el repositorio ni en la integración consultada.

## Próxima acción

Mantener NO_GO y congelación productiva. Para #1765, pedir revisión del owner sobre cierre/actualización de la rama obsoleta, sin modificarla. Para #1693, conservar solo pruebas/cambios presentes en el candidato actual y decidir si se añade una prueba de navegador responsive local. Después continuar con el siguiente issue P1.
