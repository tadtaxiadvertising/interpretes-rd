# Registro de riesgos

Actualizado: 2026-12-28 UTC. Dictamen general NO_GO.

| Riesgo | Nivel | Evidencia | Control o tratamiento |
|---|---|---|---|
| Credenciales potencialmente expuestas en UI de entorno | P0 | La vista de API mostró valores de DB, service role, JWT, Auth, cifrado y clave publicable. No se almacenaron en este documento. | Tratar secretos como comprometidos. Revisar exposición de build, rotación coordinada y revocación. Preservar claves necesarias para descifrar datos. |
| Auto Deploy externo puede publicar cambios durante la congelación | P0 | No hay verificación de estado efectivo. | No fusionar ni desplegar hasta verificar fuentes y disparadores. |
| Imagen en ejecución puede diferir de branch configurada | P0 | UI muestra servicio/configuración e historial, sin digest correlacionado. | Obtener inspect de IDs completos y evidencia de build por componente. |
| Respaldo y restauración reales no probados | P0 | Runbook sintético aprobado, sin copia real acreditada. | Mantener datos; completar controles de estación, destino, llave, alcance y autorización. |
| Catálogos de Supabase devuelven respuesta vacía | P0 | Ejecución MCP de metadatos sin tablas/políticas y sin error visible. | Revisar permisos, identidad y límites de integración. No interpretar vacío como inventario cero. |
| Cinco roles con BYPASSRLS | P1 | Consulta read-only de `pg_roles`. | Distinguir roles administrados y membresías; no revocar roles del proveedor. |
| Security Advisor | P1 | Protección de contraseñas filtradas deshabilitada y `btree_gist` en public. | Evaluar en configuración de Auth y dependencias de extensión. Sin cambios hasta revisión de impacto. |
| Escaneos históricos incompletos o no vinculados al runtime | P0 | #1827 conserva resúmenes, no reportes íntegros del escáner. | Recuperar informes originales, correlacionar digest y volver a escanear candidato aislado. |
| Control efectivo de main no probado | P1 | Ruleset activo visible, endpoint legacy 403. | Admin debe validar enforcement y bypass mediante PR controlado. |

No se hicieron cambios de configuración productiva ni rotaciones.
