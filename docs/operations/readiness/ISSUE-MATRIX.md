# Matriz priorizada de incidencias

Actualizada: 2026-12-28 UTC. El inventario GitHub del 2026-12-27 contenía 48 issues abiertos y la página 2 estaba vacía.

| ID | Prioridad | Área | Estado en el candidato/evidencia | Criterio siguiente |
|---|---|---|---|---|
| #263 | P0 | Secretos | La pantalla Easypanel renderizó valores sensibles. Exposición potencial confirmada, alcance histórico de build/runtime aún no auditado. | Dueño operativo revisa build args, logs, caché, imágenes y coordina rotaciones/invalidación con recuperación. |
| #1827 | P0 | Imágenes | Hay conteos históricos de escáner, sin informes íntegros o identidad runtime acreditada en este checkout. | Recuperar reportes por digest y escanear artefactos aislados. |
| #1805 | P0 | Respaldo | Runbook y ensayos sintéticos disponibles. No acreditan respaldo real ni restauración de datos reales. | Completar controles privados, autorización de ventana y prueba aislada. |
| #465 | P0 | GitHub | Ruleset activo leído con checks/revisión. Endpoint de branch protection devuelve 403, por lo que aplicación efectiva no se probó. | Administrador verifica bypass y PR de control. |
| #747 | P0 | Easypanel | Antecedente de webhook con respuesta ambigua. Congelación de GitHub continúa. | Correlacionar historial y verificar runtime sin reintentos. |
| #626 | P0 | DB/runtime | Conexión de los tres componentes no acreditada. | Verificación read-only independiente desde cada runtime. |
| #624 | P0 | Dependencias | El candidato tiene workflow exitoso. Riesgos de imagen OS/runtime separados en #1827. | Conservar audit de app y añadir SBOM/escaneo final de imagen. |
| #198 | P0 | Server Actions | Dockerfile del frontend no declara clave en ARG/ENV. Configuración de builder Easypanel no acreditada. | Revisar configuración de build sin mostrar valores, validar compatibilidad y recuperar rotación. |
| #643 | P0 | Nómina | La antigua discrepancia ya está resuelta en candidato. Ruta usa servicio transaccional compartido y prueba cubre contrato. | Verificar runtime/rollback y conciliación histórica read-only antes de cierre. |
| #263/#572 | P0 | Credenciales | Rotación externa no efectuada. | Preparar secuencia y recuperar claves cifradas antes de rotar. |
| #1765 | P1 | Roleplay | PR #1765 abierto, requiere revisión y está detrás de `main`. La CI de 2026-12-15 falla en `Run isolated end-to-end tests`; lint/type/Prisma y pruebas unitarias/E2E reportadas por separado pasan. En la base local, handoff e import-race pasan 40/40, pero esos resultados no validan el head del PR porque la historia diverge. | Rebasar/actualizar el PR en su rama de trabajo, reproducir el fallo aislado de E2E y ejecutar pruebas exactas en el SHA actualizado. |
| #1693 | P1 | Audio Studio | Abierto. Sin reproducción ejecutada en esta sesión. | Revisar conflicto entre administradores y cobertura concurrente. |
| #662 | P1 | Audio Studio | Abierto. Estado del candidato no inferido del título. | Contrastar código y prueba antes de clasificar como defecto actual. |
| #640 | P1 | Nómina | Defecto histórico de frecuencia. Estado actual requiere lectura focal. | Comprobar calendario/cálculo y casos quincenales. |
| #634 | P1 | Llamadas/ledger | Conciliación histórica pendiente. | Mantener lectura únicamente y demostrar unicidad/ledger. |

El resto de los 48 issues sigue abierto y no se considera reproducido solo por su estado en GitHub. Priorizar por dependencias de #625 sin cerrar incidencias sin evidencia.
