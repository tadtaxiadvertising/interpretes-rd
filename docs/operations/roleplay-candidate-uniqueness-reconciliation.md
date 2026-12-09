# Reconciliación del índice único de sesiones activas — NO-GO

## Evidencia de lectura del 2026-12-09

Revisión de código: `8527a3f6cef7553edaa850e8b460e1c57182e60e`. La migración existente es [20261026_roleplay_candidate_active_session_unique](../../prisma/migrations/20261026_roleplay_candidate_active_session_unique/migration.sql). Su ensayo existente [verifyRoleplayCandidateUniqueness](../../scripts/verify-roleplay-candidate-uniqueness-postgres.ts) comprueba el rechazo de duplicados previos, seis estados activos, historial terminal y dos conexiones concurrentes en una base desechable.

En la base conectada, el índice esperado no estaba presente y la migración no tenía registros en public._prisma_migrations. Se observaron cuatro sesiones activas vinculadas a cuatro candidatos, sin duplicados. Tres intentos STARTED incompletos coincidían con la revisión base del PR #1600; no tenían otra sesión incompatible, respuestas, trabajos ni evaluación, y sus invitaciones estaban validadas, vencidas y sin inicio ni consumo registrado. El ledger de creación tenía cero filas. Las comprobaciones opcionales de apertura, secuencial, grupo y reservas no mostraron los indicadores consultados. Esto no certifica ausencia de dependencias ni autorización para recuperar.

La ausencia del índice es una diferencia de esquema, no evidencia de duplicación consumada. El ledger de creación existe sin entrada histórica correspondiente, según el plan de despliegue atómico anterior. No asumir un historial Prisma íntegro.

## Procedimiento de revisión

1. Identificar inequívocamente el proyecto de runtime y todas las réplicas; verificar revisión exacta, CI, contención de credenciales, congelación de despliegues y respaldo restaurable. Coordinar por separado respaldo de Storage.
2. Obtener el historial de migraciones completo, contrastarlo con los objetos reales y revisar con el responsable de la base. No ejecutar migrate deploy general, migrate resolve, reset, db push ni modificar migraciones históricas para corregir diferencias sin reconciliación previa.
3. Ejecutar [diagnóstico de solo lectura](../../scripts/ci/roleplay-candidate-uniqueness-readiness.sql) con visibilidad completa. Rechazar visibilidad parcial, duplicados, índice inválido, predicado diferente, historial ambiguo o falta de acceso. El nombre del índice no basta: comprobar tabla, unicidad, validez, disponibilidad, un único campo recruitment_candidate_id y el predicado exacto de los seis estados activos.
4. En una ventana específicamente autorizada, con los escritores coordinados y el destino respaldado, seleccionar con el DBA el mecanismo de instalación y registro de la migración original. No crear una migración duplicada. La creación ordinaria de índice puede bloquear escrituras; revisar tiempo y bloqueo antes de ejecutar. No cancelar sesiones para hacer pasar el índice.
5. Repetir el diagnóstico y comprobar índice efectivo e historial coherente, sin exponer IDs. Validar el comportamiento de inserción/update concurrente exclusivamente en un entorno desechable o piloto autorizado, nunca creando duplicados de candidatos reales. Cualquier divergencia detiene el procedimiento.
6. Solo después considerar la recuperación administrativa: autorización específica, evidencia fresca, bloqueo de candidato y dependencias, transacción y recibo duradero. Seleccionar un ejercicio completo antes de una asignación independiente. Mantener historial de los tres intentos originales.

El diagnóstico devuelve activation_authorized=false siempre. No es un ejecutor, no garantiza ausencia de escritores externos ni prueba la identidad de runtime. No se ha aplicado SQL de escritura ni autorizado despliegues.
