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
