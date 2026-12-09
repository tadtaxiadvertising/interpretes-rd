# Reconciliación del historial Prisma — NO-GO

Auditoría de lectura, 2026-12-09. Fuente Git fijada en `1b8525e98a58cf606fabb41f3139dac7f2dfb855`, árbol completo: 31 directorios con migration.sql. La base conectada registra solo 20241003_add_review_started_at como terminada, sin rollback. Las otras 30 no figuran; no hay entradas ajenas al inventario ni historial irregular entre las entradas existentes. [Consulta reproducible](../../scripts/ci/prisma-history-roleplay-reconciliation.sql) con inventario fijado a esa revisión. No incluye SQL suelto fuera de los directorios convencionales. Regenerar inventario al cambiar la fuente.

## Diferenciar catálogo, historial y efectos

| Migración / ámbito | Indicador observado | Interpretación |
| --- | --- | --- |
| 20261012_z_align_roleplay_status_default | DEFAULT DRAFT | Efecto observable, no prueba de ejecución |
| 20261019_roleplay_response_unique_scenario | UNIQUE(scenario_id) validada; cero grupos duplicados | Indicador existente; contiene DELETE histórico, no repetir |
| 20261026_roleplay_candidate_active_session_unique | Índice ausente; cero candidatos duplicados en diagnóstico anterior | Protección pendiente; revisar procedimiento específico |
| 20261101_roleplay_orphaned_history_check | CHECK XOR antiguo validado, exige exactamente un propietario | Cambio esperado ausente; cero sesiones sin propietario o con dos propietarios |
| 20261108143000_roleplay_audio_job_queue | Tabla presente | Revisar columnas, restricciones, índices, ACL y datos |
| 20261108170000_roleplay_base_audio_path | Columna presente | Revisar definición y backfill |
| 20261112220000_roleplay_library_archives | Tabla presente | Revisar definición y ACL |
| 20261114233000_roleplay_studio_turn_metadata | Cinco columnas presentes | Revisar tipos y restricciones |
| 20261121210000_roleplay_creation_idempotency_ledger | Tabla presente | Revisar definición y ACL |

No se han clasificado todos los efectos de las 30 migraciones. La presencia de una tabla, columna o constraint no demuestra la totalidad de una migración ni su procedencia.

## Posible origen técnico, no atribución histórica

package.json enlaza npm run migrate a scripts/run-migration.ts. El ejecutor lee el SQL, calcula SHA-256, abre una transacción y usa bloqueo advisory, pero no registra en _prisma_migrations. El workflow deploy.yml (actualmente congelado para producción) contiene llamadas selectivas a ese ejecutor y a un guard de VPN. Esto explica cómo pueden coexistir objetos instalados y entradas históricas ausentes, no demuestra qué ejecutor los creó. Además, revisar por separado los archivos que incluyen BEGIN/COMMIT propios antes de confiar en el bloqueo o rollback exterior del ejecutor.

## Orden de resolución

- Preservar el historial original, respaldos restaurables y evidencia de los mecanismos de instalación. Confirmar contención de credenciales, runtime y congelación externa.
- Clasificar cada migración por efectos esperados, definición real de catálogo, ACL, restricciones, transformaciones de datos y evidencia histórica. Etiquetar efectos parciales o no comprobables como desconocidos; no inferir que se deben ejecutar por faltar una entrada.
- Priorizar índice de candidato y compatibilidad de titularidad, con revisión del responsable de base, ensayos de las fuentes originales en una copia aislada y ventana específica. No cancelar sesiones ni borrar respuestas para satisfacer constraints.
- Definir reconciliación formal de historial con evidencia y aprobación por migración. No automatizar prisma migrate resolve ni ejecutar prisma migrate deploy, db push o reset sobre este estado. No modificar archivos históricos.
- Solo tras resolver bloqueos, verificar nuevamente catálogo, historial, permisos y runtime antes de recuperar expedientes o activar funcionalidades.

Este informe no modifica datos ni habilita despliegues. Mantener el NO-GO hasta completar las puertas operativas. Ver también [reconciliación del índice de candidatos](roleplay-candidate-uniqueness-reconciliation.md).
