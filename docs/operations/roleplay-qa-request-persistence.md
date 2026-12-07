# Preparación autenticada de solicitudes QA (experimental)

## Alcance

El PR #1540 confirmó 5/5 workflows, pero permanecía abierto al iniciar este cambio. Esta rama parte directamente de main d4503b1 y no depende del esquema de rechazo pendiente. Separa la solicitud de rectificación de la futura aprobación: no se fabrica un identificador de aprobador ni se interpreta el preview como un acto de aprobación.

prepareRoleplayQaCorrectionRequest reutiliza la evidencia histórica verificada, la paridad de fórmulas, el límite de revisiones y las restricciones de identidad, contexto, UUID y veredicto. Devuelve el contenido exacto antes/después en centésimas, con expectedRevision (no número de revisión aplicada), sin approvedBy, digest ni fechas simuladas. El preview anterior de dos actores conserva su contrato y verifica la revisión hipotética con el lector histórico.

prepareAuthenticatedQaCorrectionRequest es server-only: autentica al solicitante con deber request en la transacción RepeatableRead, deriva elegibilidad persistida y lee historial completo. Los campos extra de la propuesta no pueden atribuir actores ni reemplazar el candidato autorizado. La consulta no inserta solicitudes, no actualiza QA y no abre una ruta. Cualquier error de autenticación o base de datos se propaga.

## Condiciones pendientes para persistencia

- Autorizar de forma independiente el ámbito candidato/sesión en el llamante; el helper solo comprueba la coincidencia y elegibilidad de los registros, no una ACL por candidato.
- Auditar los locks de destinatario de todos los escritores activos y revalidar elegibilidad, revisión y permisos bajo ellos antes de INSERT.
- Validar entrada externa con esquema estricto y límites de tamaño, y resolver UUID repetido global mediante contenido e identidad verificables.
- Dejar que PostgreSQL emita el digest y las fechas de vigencia. El borrador no prueba aprobación ni constituye recibo persistido.
- Probar el servicio real contra PostgreSQL aislado, incluidas revocaciones, cambios de contexto y respuesta perdida. Verificar CI de esta rama antes de integrar.
- No habilitar rutas, conceder permisos, ejecutar SQL staged ni desplegar durante el freeze.

Las pruebas añadidas comprueban contenido exacto, identidad derivada del servidor, denegación sin deber específico, ausencia de escrituras, revisión obsoleta, contexto no elegible y propagación de fallos. La nueva composición se valida con mocks; el piloto existente de lectura histórica no demuestra una escritura autenticada.


## Ámbito específico de candidato

#1540 y #1541 fusionados; comprobado que main 1f56a00 contiene tanto el registro de rechazos como la preparación autenticada. #1541 pasó sus 4 workflows. La API actual de reclutamiento usa acceso general por rol ADMIN; no se reutiliza ese permiso global como autorización de rectificación QA.

El esquema experimental de actores incorpora roleplay_qa_candidate_permissions, inicialmente vacío, con clave actor/candidato/deber, referencias a las identidades y candidatos existentes, índice de candidato, RLS y revocaciones a roles cliente. No se concede acceso por defecto. inspectQaCorrectionCandidateScope exige coincidencia exacta del actor autenticado, permiso global vigente, permiso explícito del mismo deber, candidato existente y sesión del mismo candidato; deniega visibilidad RLS parcial. La preparación autenticada ejecuta este control antes de leer elegibilidad o historial, dentro del mismo snapshot RepeatableRead. La identidad nunca proviene de la propuesta.

Pruebas unitarias de ámbito ausente, incorrecto y ambiguo, y ejecución del SQL exacto extraído de TypeScript en el harness PostgreSQL: candidato ajeno, sesión incorrecta, actor genérico, democión, cambio de deber, revocación y RLS. Se añaden únicamente tablas sintéticas mínimas a las dos bases desechables. Pendiente CI.

Política provisional: autorización positiva por candidato y deber, sin herencia automática al cambiar de deber. No se cambia el acceso actual a reclutamiento ni se conceden permisos reales. Aún no existe gestión autenticada ni auditoría de concesiones; la eventual reasignación de un deber puede reactivar un permiso de candidato anterior si no se revocó, por lo que se requiere política explícita de revocación y reautorización. El control nuevo se aplica solo a la preparación; las escrituras SQL staged, recuperación de recibos y otros actos todavía necesitan integrar alcance y bloqueos antes de cualquier activación. No constituye un bloqueo de destinatario ni garantiza elegibilidad futura. Mantener freeze; sin migraciones activas o despliegue.


### Extensión del ámbito a los actos SQL experimentales

Se amplía el mismo PR #1542 (todavía abierto, Storage del head anterior aprobado, otros workflows en ejecución al iniciar esta revisión). Solicitud, aprobación, rechazo y cancelación exigen ahora el permiso explícito del actor para el candidato y deber correspondiente, junto al rol y permiso global; los guards adquieren FOR SHARE de la fila de concesión y de los permisos existentes. La aprobación también bloquea la sesión actual antes del lifecycle. Finalización revalida y bloquea ambas concesiones en el orden de actores ya establecido. El recibo SQL exige la concesión vigente del aprobador original en la misma consulta; no es una escritura ni un bloqueo para operaciones futuras.

Fixtures exclusivamente sintéticos: permisos explícitos para candidatos del piloto, revocaciones del solicitante/revisor antes de finalizar y del revisor antes de recuperar recibo; carreras de revocación de ámbito contra finalización en ambos órdenes bajo READ COMMITTED. Las pruebas anteriores permanecen. No se cambia la política de concesiones/revocaciones reales. Pendiente CI del nuevo head; faltan carreras por cada acto y autorización del servicio de gestión de grants, validación del rol efectivo y locks de destinatario compartidos por todos los escritores. Los locks de concesiones no sustituyen la revalidación de elegibilidad ni la futura persistencia autenticada. No instalar ni desplegar.


## Generaciones de concesiones y prevención de reactivación

#1542 integrado con 5/5 workflows. El registro staged utiliza una secuencia BIGINT sin ciclo para emitir una generación de concesión en cada INSERT o UPDATE de permiso global, incluso si el deber vuelve al valor anterior. Las concesiones por candidato se vinculan a esa generación mediante trigger que toma FOR SHARE del rol ADMIN y del permiso global del mismo deber. El servidor sustituye la generación y fecha provistas por el cliente; no se permite reestampar una fila por UPDATE. La clave incluye la generación, por lo que una nueva concesión explícita no necesita sobrescribir una antigua. La secuencia y las funciones no reciben permisos de roles cliente.

La pérdida del rol ADMIN invalida la generación global mediante trigger staged en rbac_users. Si la visibilidad del registro está limitada por RLS, la operación falla cerrada en lugar de omitir la invalidación. Todas las consultas de ámbito y los guards de solicitud, aprobación, rechazo, cancelación, finalización y recibo exigen coincidencia exacta de generación. Restaurar rol o deber, o borrar y recrear el permiso global, no reactiva las concesiones anteriores. Los fixtures de CI comprueban estos casos, el rechazo de concesiones sin deber/ADMIN, la imposibilidad de reestampar y la denegación de recibo después de recuperar el deber; las carreras existentes reemiten explícitamente concesiones sintéticas antes de continuar. Pendiente CI.

Decisión provisional: toda actualización del permiso global invalida las concesiones por candidato, incluso una actualización sin cambio de deber. No constituye una auditoría completa: las filas antiguas son inertes, pero DELETE sigue disponible a propietarios y no existe aún registro inmutable de concesiones, actor otorgante o revocación. Las solicitudes y aprobaciones ya almacenadas no se vinculan todavía a una generación específica; tras nuevas concesiones explícitas podrían seguir siendo elegibles si superan los demás controles. Falta definir esa política, auditar la compatibilidad del trigger de rbac_users con todos los escritores y roles efectivos (incluidos los caminos de democión), retención, concurrencia de nuevas concesiones y permisos mínimos del futuro servicio. No ejecutar el SQL staged, asignar permisos reales ni desplegar durante el freeze.


## Evidencia transaccional de concesiones y revocaciones

#1543 integrado con 5/5 workflows aprobados. Se añade el registro staged roleplay_qa_permission_events, inicialmente vacío, con eventos grant/rotate/revoke, ámbito global/candidato, sujeto, candidato cuando corresponda, deber y generación antes/después, fecha de DB y roles de conexión session_user/current_user. Los triggers AFTER INSERT/UPDATE/DELETE registran únicamente mutaciones efectivas dentro de la misma transacción. La democión ADMIN produce la evidencia de rotación global por el camino existente. Las concesiones históricas no requieren FK a registros vivos para conservar evidencia tras su eliminación. Una operación fallida o revertida no deja eventos confirmados; ON CONFLICT DO NOTHING no registra una concesión inexistente.

Se bloquean UPDATE, DELETE y TRUNCATE de eventos, así como TRUNCATE de los registros de permisos para impedir revocaciones masivas sin evidencia fila a fila. RLS y revocaciones de tabla, secuencia y funciones mantienen cerrado el esquema para clientes. El piloto verifica estado inicial vacío, ACL, rollback de instalación, contenido y cardinalidad de cinco eventos, conflictos omitidos, concesiones inválidas, inmutabilidad DML y rotación por democión. Los cambios de prueba se revierten sin alterar el fixture de revisión.

Límites: esto es evidencia de mutaciones de base de datos, no una auditoría autenticada del administrador que ordenó la operación. El rol de conexión puede ser compartido, el evento global rotate no distingue por sí solo una democión de otra actualización, y el propietario/superusuario aún puede insertar evidencia directamente o modificar/deshabilitar los controles. El identificador no garantiza orden de commit entre transacciones; pueden existir saltos legítimos. Falta servicio de gestión con identidad de otorgante autenticada, motivo, autorización independiente, mínimos privilegios, política de retención y reconciliación. Las solicitudes y aprobaciones siguen sin fijar sus generaciones originales. Pendiente CI del nuevo head. No ejecutar SQL staged ni desplegar durante freeze.


## Vinculación de decisiones a concesiones específicas

#1544 integrado con 5/5 workflows. Cada concesión de candidato recibe un grant_id nuevo e irrepetible generado por la secuencia privada, además de su generación global. Revocar y volver a conceder únicamente el ámbito de candidato no reutiliza el ID aunque la generación global permanezca igual. Los eventos de concesión y revocación guardan el grant_id anterior/posterior para reconstruir la identidad exacta. El trigger de solicitud bloquea la sesión y obtiene requester_grant_id del permiso vigente, incorporado al digest versionado qa-correction-request-v3; no acepta el ID enviado por el cliente. La aprobación comprueba la concesión original del solicitante y guarda approver_grant_id del revisor actual, con bloqueos compartidos en orden de actor. La finalización exige ambas concesiones originales. No se pueden revivir decisiones pendientes mediante una nueva autorización.

Política provisional: las solicitudes obsoletas no pueden aprobarse ni finalizarse, incluso tras una concesión explícita nueva. Se permite retirar una solicitud obsoleta por su solicitante original actualmente autorizado, o rechazar una solicitud no aprobada con autorización actual del revisor y las condiciones de rechazo existentes. El acceso histórico al recibo sigue requiriendo el aprobador original y concesión vigente, no necesariamente la concesión con que finalizó: recuperar un recibo no permite una escritura. Una rectificación nueva requiere un nuevo UUID, digest y aprobación real.

Pruebas: cambio de deber y restauración, revocación exclusivamente de candidato, intentos de aprobar/finalizar con concesiones reemplazadas, registro del grant_id en auditoría y manipulación del ID. Las carreras de revocación primero utilizan una solicitud distinta por escenario, verifican rechazo tras reautorizar y exigen nueva solicitud/aprobación para finalizar. Las pruebas transaccionales antiguas preservan el control positivo mediante rollback explícito de cambios sintéticos, no mediante reautorización ficticia. Pendiente CI. No hay migración de digest previo, API, gestión autenticada de permisos ni garantía de elegibilidad futura. Mantener freeze; no ejecutar SQL staged o desplegar.


## Contrato de entrada y frontera de concurrencia

#1545 integrado con 5/5 workflows aprobados. La preparación autenticada valida entrada desconocida mediante Zod estricto antes de consultar la base de datos: únicamente sesión esperada, QA esperado, revisión esperada (0..999), UUID, cinco dimensiones exactas de 0..10 con hasta dos decimales, crítico booleano y motivo acotado. Rechaza campos adicionales, incluidos actores, candidato, puntuación anterior, concesión, digest y vencimiento. No coerciona valores. Normaliza UUID y espacios exteriores del motivo. No sustituye el control de tamaño del cuerpo HTTP ni la autenticación, la elegibilidad o la comprobación global del UUID.

Se corrige la elegibilidad cuando sequential_owner_key existe y contiene un valor aunque no haya fila correspondiente en el registro secuencial. Las marcas no nulas, incluso vacías, se rechazan. Pruebas unitarias de metadatos ausentes/huérfanos y piloto Prisma con metadatos sintéticos dentro de una transacción revertida. Pendiente CI.

### Bloqueo de destinatario: hallazgo antes de persistir

Revisión del commit e103eb3: src/app/api/admin/roleplays/route.ts emplea pg_advisory_xact_lock(hashtextextended(roleplay:candidate:<id>,0)) en la creación administrativa; revisar también las variantes de lockKey de asignación y publicación. src/app/actions/roleplay.ts, startCandidateRoleplay, utiliza inspectLegacyRetryBoundary (FOR UPDATE de sesión previa), FOR SHARE de QA y CAS de aplicación antes de crear sesión de reintento. No se demuestra que ambos escritores compartan un único lock por candidato. El lock de una sesión no protege la ausencia de sesiones nuevas creadas por otra ruta. RepeatableRead tampoco garantiza por sí solo una elegibilidad actual al escribir.

No habilitar INSERT desde el servicio todavía. Siguiente gate: inventariar todos los escritores de sesiones, escenarios, asignaciones y elegibilidad, definir orden común candidato/sesión/QA/concesión, incluir rutas de reintento, creación y publicación, y probar carreras reales sin comprometer el flujo existente. Después, persistir una solicitud nueva tras revalidación bajo locks, manejar UUID global repetido sin éxito implícito y recuperar recibo exacto emitido por DB. La validación estricta y la corrección de elegibilidad no son por sí mismas autorización de escritura. Sin cambios de comportamiento en escritores productivos, rutas nuevas, migraciones o despliegue durante freeze.


## Compatibilidad de bloqueos: reintento individual

#1546 integrado con 4/4 workflows aprobados. Se verifica que src/app/api/admin/roleplays/route.ts adquiere la clave roleplay:candidate:<id> con pg_advisory_xact_lock(hashtextextended(key,0)) en la asignación masiva a candidatos, reserva individual y publicación individual. No se modifica esta ruta. El reintento startCandidateRoleplay adquiere esa misma clave dentro de su transacción ReadCommitted, antes de inspectLegacyRetryBoundary (lock de sesión). Después del lock de sesión vuelve a comprobar que la sesión EVALUATED/FAILED pertenezca al candidato y que no exista otra sesión no cancelada/expirada con fecha igual, posterior o desconocida; si la fuente no tiene fecha, tampoco se permite crear el reintento. Se conserva la comprobación QA, CAS de aplicación y creación de escenarios existentes. No se adquiere el lock durante red o audio ni se cambia el flujo de reanudación normal.

Pruebas unitarias: clave exacta, orden lock de destinatario / sesión / fuente vigente / transición, ausencia de escrituras o entrega de acceso en caso de resultado de lock anómalo o intento más reciente. Piloto Prisma con dos conexiones aisladas: pg_try_advisory_xact_lock comprueba contención frente a la expresión administrativa original y disponibilidad de otro candidato; después del rollback la clave se puede adquirir. Comprueba fuente antigua, nueva, cancelada y empate de fechas mediante datos sintéticos revertidos. Pendiente CI del nuevo head.

Alcance deliberadamente parcial: bloqueo consultivo solo coordina escritores que cooperan. Aún falta inventariar y probar otros escritores de sesiones, reasignación de propiedad, eliminación, cambios de escenarios y flujos secuenciales/grupales, y verificar carreras con cambios de aplicación. No se declara resuelto el gate general de persistencia QA; no se añade INSERT de solicitudes, migración ni despliegue. Mantener freeze.


## Compatibilidad de bloqueos: cancelación administrativa individual

#1547 integrado con 4/4 workflows aprobados. PATCH /api/admin/roleplays/[id] ahora descubre el destinatario dentro de una transacción ReadCommitted, adquiere el mismo lock consultivo de candidato que la asignación/reintento, y relee estado y propiedad antes de cancelar. El UPDATE compare-and-set exige el candidato, intérprete y estado observados. Un cambio de propietario, desaparición o cambio de estado incompatible provoca conflicto; una cancelación concurrente ya confirmada conserva la respuesta idempotente. La sesión EXPIRED sigue sin poder cancelarse. Los errores de lock no se exponen al cliente. No se toma lock de candidato para sesiones exclusivamente de intérprete. Autenticación, coincidencia Bearer/cookie y respuestas privadas permanecen.

Pruebas unitarias de orden, cambios de propiedad/estado, desaparición, lock anómalo, excepción de lock, idempotencia concurrente y compatibilidad con intérpretes. Pendiente CI. El piloto de #1547 ya verificó la clave compartida con PostgreSQL; no se ha probado todavía una carrera extremo a extremo contra esta ruta real.

Otros escritores encontrados en a9e33b0: deleteCandidate en src/app/actions/recruitment.ts cancela sesiones y elimina candidato en una transacción sin el lock compartido; DELETE src/app/api/v1/recruitment/[id]/route.ts elimina directamente el candidato. Requieren reconciliar la política de eliminación, vínculos de QA, referencias y cascadas antes de cambiar ambos. La publicación directa revisada en uploads/publish/route.ts utiliza contrato de intérprete, no constituye evidencia de cobertura de todas las variantes futuras. Pendientes otros escritores y carreras, persistencia QA y protección histórica ante cambios administrativos. No desplegar ni ejecutar SQL staged durante freeze.


## Compatibilidad de bloqueos: eliminación de candidatos y protección histórica

#1548 integrado con 3/3 workflows aprobados. El esquema Prisma declara RoleplaySession.recruitmentCandidate ON DELETE SET NULL y RecruitmentApplication.candidate ON DELETE CASCADE. La antigua acción deleteCandidate cancelaba sesiones antes de eliminar el candidato; el endpoint DELETE /api/v1/recruitment/[id] eliminaba directamente. Ambos podían perder la relación de titularidad de evaluaciones, incluso si las puntuaciones seguían almacenadas.

Se introduce deleteCandidateWithoutRoleplayHistory, compartida por ambas superficies autenticadas, con transacción ReadCommitted, lock consultivo de destinatario existente y FOR UPDATE del candidato antes de leer el historial. El lock de la fila padre impide que una inserción o reasignación con FK a ese candidato se confirme en paralelo sin coordinarse; esta garantía presupone la FK efectiva del esquema declarado. Una lectura posterior verifica visibilidad RLS y existencia de cualquier sesión asociada, sin excluir CANCELLED/EXPIRED. Cualquier result_roleplay no nulo (incluido cero) protege el expediente. Si no hay evidencia, se conserva el hard-delete existente y su contrato de éxito; la acción y la API retornan conflicto si hay historial, sin cancelar sesiones ni modificar puntuaciones. Errores de conexión no se exponen.

Decisión provisional y cambio deliberado de comportamiento: bloquear hard-delete de TODO candidato con alguna sesión vinculada, incluso un borrador nunca iniciado. No se implementa archivado ni anonimización ni se elimina evidencia para eludir el bloqueo. Para candidatos sin historial de roleplay se conserva la eliminación preexistente, que puede eliminar otras relaciones de reclutamiento en cascada; no constituye una política de retención integral. No se modifican otros procesos administrativos de baja o desvinculación. Un historial ya separado del candidato no puede reconstruirse mediante este guard; verificar esquema y datos efectivos antes de desplegar.

Pruebas unitarias de ambas interfaces, identidad, lock, visibilidad, resultados protegidos y eliminación permitida. El piloto Prisma añade la FK SET NULL y campo de puntuación histórica solo al fixture PostgreSQL desechable y verifica casos con sesión evaluada/cancelada, puntuación cero, eliminación permitida y repetición sin registro. Pendiente CI y prueba de carrera real de inserción contra eliminación en ambos órdenes. Falta inventario completo de otros escritores, política de retención/archivado, y persistencia QA. Sin eliminación real, migraciones activas ni despliegue durante freeze.


### Carreras de eliminación contra inserción de sesión

Se amplía el PR #1549 mientras continúa abierto. El piloto PostgreSQL del head 8b5125f ya aprobó; los otros tres workflows seguían en ejecución en la última comprobación. No se modifica la política ni el servicio de eliminación. El nuevo piloto utiliza dos conexiones Prisma a la misma base CI desechable y verifica mediante pg_blocking_pids una espera real, sin confiar solamente en retrasos temporales. El escritor de sesión omite deliberadamente la clave consultiva para probar la protección independiente de la FK.

- Inserción primero: el INSERT retiene KEY SHARE sobre el candidato. La eliminación espera al tomar FOR UPDATE, y tras el commit de la inserción debe retornar protected al leer el historial en una sentencia fresca. Se verifica que candidato y propiedad de sesión permanezcan intactos.
- Eliminación primero: se mantiene abierta la transacción del servicio real después de DELETE, mediante un adaptador de prueba que únicamente controla el momento del commit. El INSERT concurrente espera por la FK y, tras el commit, debe fallar con violación de FK 23503. Se exige ausencia de candidato y de sesión huérfana.

Ambas operaciones usan READ COMMITTED; las pruebas comprueban resultados finales y solo crean/limpian identificadores sintéticos en CI. Nuevo head pendiente de validación. Esto no garantiza protección si falta la FK efectiva, si se deshabilitan constraints, si se reasigna historial preexistente antes de la comprobación, ni cubre otras relaciones de reclutamiento o rutas no auditadas. Mantener freeze y no ejecutar eliminaciones ni migraciones productivas.


### Corrección de la aserción y carreras de rollback

Head d7d0e90: 3/4 workflows aprobados; el job PostgreSQL 146306608529 pasó instalación staged, recibos y locks SQL, pero falló una aserción del piloto Prisma. El registro CI confirma P2010 con meta.driverAdapterError.cause.kind=ForeignKeyConstraintViolation, originalCode=23503 y constraint.index=ci_roleplay_candidate_fk, no meta.code. El fallo observado fue de estructura esperada del error, no ausencia de bloqueo referencial. Se comprueba ahora la ruta exacta y el nombre de FK, sin aceptar errores genéricos. La verificación de ambos estados finales permanece.

Se añaden dos carreras de rollback bajo READ COMMITTED: una inserción revertida libera el lock y permite eliminar el candidato sin historial confirmado; una eliminación revertida permite que el INSERT bloqueado se confirme con su propietario intacto, y una eliminación posterior resulta protected. Se comprueba la espera real y se limpian únicamente IDs sintéticos 74..77 en la base CI desechable. Nuevo head pendiente CI; no se cambia el servicio, la política de retención ni el esquema productivo. No integrar ni desplegar durante freeze.
