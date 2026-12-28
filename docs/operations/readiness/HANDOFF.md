# Handoff de continuidad

Fecha: 2026-12-28 UTC. Mantener NO_GO.

Worktree existente: rama `codex/recovery-certification-20261227`, checkout bajo `C:/Users/Arismendy/.codex/worktrees/recovery-certification/interpretes-rd`. La base anterior del handoff fue `aa572e049cdafb2c8df3a2babd8500926037b91d`; commits locales anteriores `0fe002214` y `3cd52214d`. Esta continuación agregó commits locales `c86eb9f26` (#1765), `13ae40b28` (#1693) y `35bd67c85` (guards de calendario). SHA final probado de código: `35bd67c85`. Mantener cambios locales aislados.

No repetir los cuatro workflows aprobados en el mismo SHA salvo que un cambio los invalide. No volver a consultar pantallas que renderizan valores de entorno. Revisar presencia y configuración con herramientas que redaccionen en origen.

## Siguiente tarea exacta

Completar mapa de autorización #384 en las rutas API y Server Actions restantes que solo tienen revisión estática. Mapear callers, fuentes de credencial y ownership. Añadir pruebas negativas de credenciales mixtas donde falten. No cambiar guardas sin defecto reproducible.

El handoff con token reusado tuvo regresión antes/después y su suite focal pasó 54/54. #1693 protege transiciones, audio, borradores y foco. Nueve suites relacionadas pasaron 189/189. Chromium real pasó a 390/768/1280 en 3/3 con fixtures sintéticos y capturas sanitizadas, sin certificar portal autenticado. La autorización de calendario pasó 4/4 y bloquea Prisma en intentos no autorizados. `npm run lint` pasó con siete warnings ya clasificados. `npm run build` pasó. Los commits anteriores a la actualización documental son `c86eb9f26`, `13ae40b28` y `35bd67c85`. No hubo push ni deploy.

La asignación masiva y su preflight/eligibilidad pasaron 142/142. La transacción vuelve a comprobar candidatos y sesiones bajo locks ordenados. No se ejecutó una carrera real contra PostgreSQL porque el guard del verificador requiere un endpoint local desechable en puerto 5432, ocupado actualmente por un servicio no clasificado. Audio worker lease/heartbeat/polling pasó 24/24 unit tests. El script CI cubre crash/recovery, pero esa integración no se repitió fuera de CI.

La revisión de #634 confirmó 56/56 pruebas focales para llamada terminada, Quick Log API/Server Action y validación/error. `addManualCall` admin solo escribe `CallSession`, pendiente de política. Los dos Quick Log cuentan con ledger transaccional, pero no request-key duradero entre envíos distintos; SQL staged sigue desconectado. No se intentó DDL ni consulta de datos reales.

QA y revisiones pasaron 86/86, baja/historial 44/44, y menú/roster 10/10. La evidencia completa no cubre sesión de portal autenticada ni contrato de trigger en producción.

## Bloqueos que no se deben resolver por atajo

No fusionar a main ni desplegar durante incertidumbre de Auto Deploy. No rotar secretos sin mapa de consumidores, clave recuperable y plan de invalidación. No migrar roles/RLS en Supabase. No exportar datos reales ni restaurar en producción. No activar cron o webhooks.

Mantener documentos de este directorio al final de cada ciclo material.
