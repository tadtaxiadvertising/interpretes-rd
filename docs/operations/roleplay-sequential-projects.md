# Propuesta de roleplays secuenciales por proyecto

Estado: política experimental aislada, no conectada a las rutas de publicación. No autoriza migraciones, creación de sesiones ni despliegues.

## Restricciones comprobadas
- `RoleplaySession` tiene un índice único parcial por candidato para DRAFT, INVITED, STARTED, IN_PROGRESS, SUBMITTED y UNDER_REVIEW. Se conserva.
- El guard de propiedad actual bloquea también EVALUATED, PASSED y FAILED. No debe relajarse globalmente.
- La huella de producción de Studio usa una muestra del archivo y metadatos editoriales, es local y orientativa, no una prueba de identidad ni de destinatario.
- La creación con clave de idempotencia actualmente solo admite intérpretes individuales. La publicación de grupos personalizados tiene su propia bandera deshabilitada por defecto.

## Propuesta conservadora
Una versión inmutable de proyecto contendría un identificador emitido por el servidor y partes numeradas contiguamente, con digest de cada paquete canónico, calculado a partir de metadatos validados y hashes completos de audio. La versión no puede redefinirse después de su primera asignación. No confiar en IDs, hashes de muestra o nombres de archivo aportados por el navegador como evidencia de identidad; el servidor debe verificar contenido y autorización. Una edición posterior crea una versión distinta y requiere revisión.

Registrar una relación persistente entre destinatario (tipo e ID), versión, número de parte y sesión. No reutilizar una sesión de otra parte ni su QA. Diseñar unicidad de destinatario + versión + parte, propiedad inequívoca, integridad referencial y política de eliminación explícita. Reconciliar CANCELLED/EXPIRED con una futura operación controlada; no permitir sustituciones silenciosas. No inferir identidad de sesiones históricas ni rellenar metadatos retroactivamente sin evidencia.

La primera fase propone una sola sesión activa por destinatario y progresión en orden. Permitir parte N únicamente cuando las anteriores estén registradas y evaluadas (EVALUATED o PASSED), sin sesiones bloqueantes ajenas. FAILED requiere revisión administrativa separada; esta es una decisión provisional de producto, no una nueva regla de reclutamiento. El estado EVALUATED necesita validación funcional con QA y reclutamiento antes de activar la política. No crear automáticamente la siguiente parte, modificar etapas ni enviar invitaciones nuevas por esta política.

## Fases y condiciones de salida
1. Política pura y casos de prueba, incluidos historial incompleto, ajeno, duplicado, cancelado y parte fallida. Sin cambios en POST/GET.
2. Auditar lectores de sesiones (portal de candidato, intérprete, acceso, QA, notificaciones, biblioteca, reclutamiento), transiciones y selección de sesión actual. Confirmar semántica de EVALUATED/PASSED/FAILED y comportamiento cuando hay varias sesiones históricas.
3. Diseñar esquema y SQL únicamente como propuesta fuera de migraciones activas. Evaluar backfill, RLS/permisos, índices, retención, borrado, recuperación, rollback y compatibilidad con aplicaciones antiguas. Probar en base aislada. No eliminar el índice parcial actual.
4. Implementar registro de versión y parte verificados, validación y recibo idempotente de grupo, vinculados a la misma transacción. Bajo los bloqueos existentes por destinatario, leer el historial completo de su propiedad y volver a evaluar la política; usar orden estable de locks. Verificar concurrencia real en PostgreSQL y rechazo de solicitudes legacy que intenten saltar el guard. La consulta de elegibilidad es solo orientativa.
5. Incorporar UI de progreso por destinatario y parte, confirmación explícita, recuperación de resultados inciertos y navegación a la siguiente parte. No tratar un recibo local como prueba de publicación. Exponer solo los datos necesarios para administradores autorizados.
6. Mantener bandera de activación deshabilitada hasta aprobación, CI, revisión independiente, prueba aislada, respaldo y procedimiento de rollback. Aplicar `easypanel-incident-freeze.md`: no publicar ni fusionar deliberadamente si Auto Deploy externo es desconocido.

## Pruebas obligatorias antes de conectar la política
- Dos solicitudes concurrentes del mismo destinatario/parte: una sola creación confirmada.
- Dos partes simultáneas: no se salta el orden ni se infringe el índice de sesión activa.
- Identidad de proyecto falsificada, contenido cambiado o destinatario no autorizado: rechazo sin escrituras ni carga.
- Sesión histórica sin metadatos, evaluaciones de otro proyecto y candidato con vínculo histórico de intérprete: conservar la propiedad y bloqueos existentes.
- Reintento después de una respuesta perdida: recuperar resultado, no duplicar sesión ni audio.
- Acceso de candidato y evaluación de partes sucesivas: no sobrescribir QA previa ni cambiar etapas automáticamente.
- Migración/rollback probado con datos sintéticos, compatibilidad de la versión anterior y preservación de sesiones, audios y recibos.

La política pura no demuestra que estas condiciones de infraestructura y negocio estén satisfechas. No es una autorización para crear partes reales.
