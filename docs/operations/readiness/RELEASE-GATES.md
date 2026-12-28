# Gates de publicación

Estado: NO_GO. Última revisión: 2026-12-28 UTC.

| Gate | Estado | Evidencia/condición para avanzar |
|---|---|---|
| SHA candidato y CI | PASS para `aa572e049cdafb2c8df3a2babd8500926037b91d` | Cuatro workflows del candidato completos en success. Repetir si cambia el SHA. |
| Protección main | PARTIAL | Ruleset activo, revisión y tres checks. Falta prueba de enforcement/bypass por limitación de permisos de API. |
| Congelación GitHub | PASS | Tres jobs de deploy con `if: false`. |
| Contención Auto Deploy/Easypanel | BLOCKED | Verificar triggers, watchers y webhooks en UI/configuración efectiva. |
| Credenciales | BLOCKED P0 | Inventario sin valores, rotación coordinada, pruebas, revocación y rollback. |
| Identidad runtime/digests | BLOCKED P0 | Container ID, Image ID, RepoDigest y proveniencia para los tres servicios. |
| Vulnerabilidades de imágenes | BLOCKED P0 | Reporte completo por imagen, SBOM y escaneo del candidato final con DB fresca. |
| Supabase S21 | BLOCKED | Recuperar SQL original y validar SHA esperado. |
| Supabase S22 | BLOCKED | Probar identidad, TLS y permisos de frontend, API y worker. |
| Supabase S23 | BLOCKED | Acreditar respaldo real y restauración aislada. |
| Calidad de código | PASS sujeto a mismo SHA | Cuatro workflows completados. Defectos posteriores requieren pruebas focales. |
| Autorización y privacidad | PARTIAL | Candidato tiene gates de roleplay y nómina, falta certificación integral por flujos y runtime. |
| Rollback | BLOCKED | Identificar artefacto preservado y probar reversión en entorno aislado. |
| Publicación controlada | BLOCKED | Requiere gates operativos anteriores y autorización específica. |

No declarar READY_FOR_CONTROLLED_RELEASE mientras haya gates P0 bloqueados. PRODUCTION_VERIFIED requiere comprobación directa después de una publicación autorizada.
