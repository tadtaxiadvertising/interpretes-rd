# Rectificación administrativa de QA de roleplay — propuesta aislada

Estado: experimental, sin rutas, escrituras, migraciones, flags o autorización de activación.

## Motivación

Los PR #1517–#1519 protegen reintentos, QA vigente y mutaciones genéricas. El CI de #1519 fue aprobado y el PR se integró. La API QA genérica no debe utilizarse para rectificar notas vinculadas a roleplay: tiene una escala diferente y no reconcilia el resultado de reclutamiento. Una rectificación tampoco puede limitarse a sustituir qa_score_id; eso perdería la referencia operativa a la evaluación original.

## Primera etapa propuesta

El helper puro qa-correction-preview verifica identidad de sesión/QA, revisión esperada, propiedad previamente verificada, ausencia de intentos posteriores, ausencia de origen grupal/secuencial y requisito de apertura explícitamente falso. Solo admite EVALUATED, QA sin vínculo a producción, dimensiones completas de 0–10 con hasta dos decimales y total original igual al cálculo canónico. Recalcula el resultado propuesto con la misma función de evaluación y exige motivo de 10–1000 caracteres. Rechaza cambios de aprobado a fallido y viceversa, y cambios sin efecto en las dimensiones o error crítico. La salida es solo una vista previa; no acredita permisos ni autoriza escrituras.

Esta restricción de producto es deliberadamente provisional. No corrige resultados inconsistentes automáticamente, ni acepta metadatos de apertura desconocidos. Incluso un cambio de nota que conserva el veredicto puede cambiar la recomendación de coaching y el resultado del candidato. Por ello requiere conciliación antes de activarse.

## Contrato futuro (no implementado)

- Autorizar al administrador en servidor; definir permiso específico y separación entre solicitante y aprobador. No aceptar afirmaciones de propiedad, revisión o ausencia de intentos posteriores provenientes del cliente.
- Crear un registro inmutable de revisión con identidad de sesión y evaluación original, número de revisión, valores anteriores/propuestos, versión de fórmula, motivo, actor, aprobador, fecha y clave de idempotencia. No borrar ni sobrescribir la evaluación original, ni guardar audios o datos clínicos en el motivo. Establecer retención y acceso antes de activar.
- Leer y validar historial y aplicación bajo el mismo bloqueo de destinatario utilizado por publicación/reintento; definir orden estable de sesión, QA, registro de revisión y aplicación. Comprobar concurrencia con escritores existentes, incluidos borrados y cambios de propietario. Rechazar solicitudes obsoletas; un reintento de una petición confirmada debe devolver el mismo recibo.
- Acordar qué registro representa la nota efectiva, qué lectores deben consumirlo (QA, reclutamiento, notificaciones, exportación, portales y proyecto secuencial), y actualizar la nota resumida solo en una transacción autorizada y coherente. No promover ni retroceder etapas automáticamente. Diseñar una política separada para cambio de veredicto, apertura, grupos y partes secuenciales.
- Probar SQL/FK, dos correcciones concurrentes, carrera con reintento y evaluación, respuesta perdida, rollback, permisos efectivos y lectura compatible. No habilitar si una ruta antigua puede ignorar la revisión efectiva.
- Mantener congelación de despliegue hasta verificar operación y Auto Deploy externo según easypanel-incident-freeze.md.

## Evidencia de esta fase

Pruebas unitarias del preview: cambio con mismo veredicto, identidad/revisión incorrecta, contexto no verificado, sesión no admitida, puntuación inconsistente, propuesta inválida, ausencia de cambio y ambos sentidos de cambio de veredicto. Pendiente CI; no existe evidencia de persistencia ni concurrencia real de correcciones. No se ha modificado el flujo de evaluación activo.


## Registro de revisiones — diseño SQL staged

PR #1520 integrado con 3/3 workflows aprobados. El borrador `staged-sql/roleplay-qa-revisions.sql` conserva la evaluación original y añade una cadena inmutable de revisiones numeradas. La FK compuesta vincula sesión y QA original y restringe desvinculación/borrado. La solicitud tiene UUID único, solicitante y aprobador distintos, motivo y versión de fórmula. El trigger bloquea primero sesión, luego QA, comprueba evidencia original y continuidad de la cadena. Rechaza cambiar el veredicto y no autoriza actualizar la nota efectiva ni el embudo. La puntuación se representa en centésimas enteras con redondeo decimal exacto; puede diferir de ties en la fórmula JS histórica. No normalizar ni corregir discrepancias automáticamente; reconciliar ambos contratos antes de activar.

El esquema está fuera de migraciones activas, termina en ROLLBACK y no concede acceso de aplicación. El nuevo workflow PostgreSQL 16 desechable prueba rollback, ACL/RLS, vínculo original, cadena, duplicación de petición, veredicto, autoaprobación e inmutabilidad de las revisiones. Pendiente resultado CI. El fixture simplifica tablas y no certifica el esquema completo Prisma ni concurrencia entre escritores reales.

Bloqueos pendientes: retención y borrado (incluidas FK y costes de índice), identidad/autorización real de solicitante y aprobador, consistencia de todos los lectores y nota efectiva, control de versiones e idempotencia con recuperación de recibo, verificación de propietario, historial posterior, origen grupal/secuencial y apertura, locks de destinatario y pruebas concurrentes. El trigger no bloquea modificaciones directas de las dimensiones de QA original por otros escritores privilegiados; detecta discrepancias al añadir una revisión. RLS y revocaciones directas no certifican permisos heredados, propietarios, bypass ni TRUNCATE privilegiado. No activar ni convertir a migración hasta resolver estas condiciones. Mantener congelación de despliegue.
