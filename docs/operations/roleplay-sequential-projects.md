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

La primera fase propone una sola sesión activa por destinatario y progresión en orden. Permitir parte N únicamente cuando las anteriores estén registradas, tengan estado EVALUATED o PASSED **y un veredicto QA aprobado verificado por sesión**, sin sesiones bloqueantes ajenas. FAILED o un veredicto fallido requieren revisión administrativa separada; la falta de evidencia se bloquea. EVALUATED por sí solo no acredita aprobación. Esta es una decisión provisional conservadora de producto, no una nueva regla de reclutamiento. No crear automáticamente la siguiente parte, modificar etapas ni enviar invitaciones nuevas por esta política.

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

## Auditoría inicial de lectores y transiciones (2026-12-03)

Revisión estática del código en main, SHA bd3342a053fed1d7e1c4eea09c97cdb02bd4ce3d. No es una prueba de ejecución ni una auditoría exhaustiva.

| Componente | Comportamiento observado | Condición previa a habilitar secuencias |
|---|---|---|
| `src/app/candidate/page.tsx` | Selecciona la sesión más reciente por createdAt y habilita inicio solo en ROLEPLAY_PENDING/ROLEPLAY_IN_PROGRESS. Detecta fallos EVALUATED mediante QA. | Mostrar parte vigente por identidad explícita, no solo fecha; conservar historial y separar ejercicios ajenos. |
| `src/app/actions/roleplay.ts` (inicio) | Lee la última sesión no excluida; el reintento de QA copia escenarios y crea una nueva sesión bajo una transición de reclutamiento. | Vincular reintentos a una política explícita; no duplicar una parte ni saltar la unicidad. |
| `src/app/actions/roleplay.ts` (envío y evaluación) | Envía a ROLEPLAY_REVIEW; guarda EVALUATED para aprobados y fallidos, actualiza resultRoleplay del candidato, y solo score.passed avanza a INTERVIEW_PENDING. | Persistir veredicto canónico por sesión; decidir cuándo el proyecto completo finaliza la fase. No promover a entrevista tras una parte intermedia ni sobrescribir la nota global sin una regla aprobada. |
| `src/app/actions/recruitment.ts` | deriveCanonicalFunnelStep usa el estado de la sesión más reciente. El borrado del candidato cancela todas las sesiones no canceladas/expiradas. | Auditar selección de sesión, agregación de resultados, conservación y borrado de vínculos secuenciales. |
| `src/app/api/dashboard/roleplays/route.ts` | Lista sesiones propiedad del intérprete (recruitmentCandidateId null) ordenadas por fecha. | Mantener propiedad y distinguir proyecto, versión y parte; no exponer ejercicios de otros candidatos. |
| `src/app/api/roleplay/start/route.ts` y `validate-invite-by-code/route.ts` | Vinculan invitación a sesión y revalidan transiciones mediante CAS. | Verificar invitaciones de partes futuras, caducidad y acceso a la parte vigente sin relajar autorización. |
| `src/app/admin/roleplays/[id]/page.tsx` | Lee sesión y escenarios por ID. | Mostrar parte y versión en QA sin cambiar la asociación individual del resultado. |
| `prisma/schema.prisma` | QA única por sesión e índice parcial único por candidato activo. | Preservar ambas restricciones y probar concurrencia en base aislada. |

**Bloqueo confirmado:** el estado EVALUATED no equivale a aprobado, y el flujo actual de reclutamiento avanza a entrevista después de una evaluación aprobada. Por tanto, la política experimental exige ahora evidencia QA aprobada por sesión; no debe conectarse a creación hasta definir el resultado agregado y la transición al finalizar todas las partes. El valor resultRoleplay del candidato es mutable y no es evidencia de aprobación de una parte concreta. La forma de obtener y validar el veredicto canónico, incluida la rúbrica de apertura si procede, requiere diseño y pruebas separados.

Pendiente auditar en profundidad la autorización de sesión, QA, notificaciones, reconciliación del embudo, biblioteca y demás lectores (incluidas integraciones externas) antes de proponer migración o habilitar una ruta. Ninguna regla activa se modifica en este PR.

## Evidencia QA por sesión — verificador experimental

El módulo `src/lib/roleplay/sequential-qa-evidence.ts` es una función pura, sin consultas ni escrituras. Reutiliza `calculateRoleplayScore` y su umbral actual de 70/100. Valida el vínculo de la nota QA con la sesión, evaluador, fecha de evaluación, cinco dimensiones y error crítico explícito; no admite una nota de llamada de producción como evidencia de roleplay. Si los estados PASSED/FAILED contradicen el cálculo, o el total guardado no coincide, devuelve unknown. Una sesión EVALUATED puede estar aprobada o fallida.

Las dimensiones se almacenan en Decimal(5,2), mientras el cálculo original admite mayor precisión. Una diferencia producida por redondeo también queda sin verificar: no introducir tolerancias que puedan alterar el resultado alrededor del umbral. Antes de activar, diseñar un recibo inmutable con versión de fórmula y precisión definida, y un adaptador server-only que convierta decimales de forma explícita, lea relaciones y evidencias en una instantánea consistente bajo el lock correspondiente. No certificar notas históricas automáticamente ni asumir que un resumen de candidato representa una parte.

La apertura requiere conocer explícitamente si se exige. Si es obligatoria, verificar la grabación confirmada y ruta canónica asociada a la sesión, identidad de sesión y evaluador de la rúbrica, y los cinco criterios booleanos completos. La rúbrica no modifica la puntuación oficial actual: una respuesta negativa no se convierte automáticamente en una nueva condición de fallo; esa decisión corresponde a una política QA aprobada. No inferir que la apertura no es obligatoria por una bandera desactivada o ausencia de esquema. Este verificador no acredita existencia real del objeto Storage ni identidad del contenido; el futuro adaptador debe comprobar las garantías de persistencia y autorización.

Las pruebas sintéticas cubren el umbral, fallo evaluado, error crítico, nota ajena o incompleta, inconsistencias, apertura y conexión con la política pura. Falta definir la evaluación agregada del proyecto, el recibo de aprobación inmutable y la transición de reclutamiento exclusivamente al cierre del proyecto, además de probar concurrencia y recuperación en una base aislada. No hay integración con rutas, migraciones, cambios de reglas activas ni despliegue.

## Resultado global experimental

`sequential-project-result.ts` compone la política de progresión y el verificador QA. Recibe el historial completo de un único destinatario bajo un futuro bloqueo de servidor; valida identidad de partes, digest, unicidad de sesión y de QA dentro de la versión, y no permite huecos ni partes posteriores a una pendiente/fallida. Conserva el bloqueo de sesiones ajenas. El resultado distingue incompleto, revisión requerida, completo e inválido, y propone la siguiente parte únicamente si la política aislada lo permite. No genera una nota global cuando hay evidencia pendiente, inválida o no aprobada.

Como propuesta provisional de presentación, solo cuando todas las partes tienen aprobación verificada se calcula la media aritmética de sus notas, con el mismo peso por parte y redondeo a dos decimales mediante centésimas enteras. No se permite compensar una parte fallida con otra alta. Una media por intervención, duración o dificultad puede producir un resultado distinto; antes de persistir o usar esta nota debe aprobarse el criterio de agregación y la semántica de aprobación completa con QA/reclutamiento. Este cálculo no modifica resultRoleplay, no emite un recibo de aprobación y no autoriza avanzar a entrevista. No se han conectado rutas ni ejecutado migraciones.

## Registro persistente — diseño SQL aislado

Propuesta: [roleplay-sequential-registry.sql](staged-sql/roleplay-sequential-registry.sql). **No es una migración activa.** Está fuera de prisma/migrations, no otorga permisos ni realiza backfill manual; la propuesta actual añade una columna generada y una restricción a roleplay_sessions solo dentro de la transacción aislada y termina deliberadamente con ROLLBACK. La revisión local no dispone de PostgreSQL; queda pendiente ejecutar pruebas de integración en un servidor desechable sin conexiones a producción.

| Entidad | Identidad | Restricción principal |
|---|---|---|
| roleplay_projects | UUID emitido por servidor | Identidad estable, sin audio ni datos clínicos |
| roleplay_project_versions | UUID + proyecto/número de versión | Manifiesto SHA-256, total declarado y sellado irreversible |
| roleplay_project_parts | versión + número | Digest de paquete canónico y orden contiguo antes de sellar |
| roleplay_project_assignments | sesión existente | Un destinatario exacto, versión sellada, parte y digest; unicidad por destinatario/versión/parte |

El borrador de versión y todas sus partes deben crearse y sellarse en una sola transacción del futuro servicio; ante un fallo se revierte todo. El sellado comprueba cantidad y rango de partes (la PK garantiza unicidad); las inserciones de partes bloquean la fila padre. El servidor calculará los digests completos, no confiará en declaraciones de cliente. El SQL solo comprueba formato, identidad y referencias, no la correspondencia de un hash con el contenido. No se alteran los índices activos de roleplay_sessions ni el vínculo único con QA. Los UUID deberán emitirse con un generador del servidor. Una versión nueva exige revisión del ejercicio, no reemplaza las asignaciones existentes.

### Bloqueos antes de convertir el diseño en una migración

- La comprobación inicial de propietario ahora se complementa con una FK compuesta que referencia la identidad efectiva generada en roleplay_sessions. La precedencia del candidato se mantiene, y no puede cambiar el propietario efectivo de una sesión vinculada sin resolver el vínculo. El cambio de intérprete provisional en una sesión de candidato no cambia dicha identidad. Una columna STORED puede reescribir la tabla y adquirir locks costosos; evaluar tamaño, disco, bloqueo y compatibilidad en una réplica aislada antes de diseñar una migración. Aún falta verificar carreras de cambio de propietario a distintos aislamientos y compatibilidad de todos los escritores legacy.
- Las referencias RESTRICT bloquean borrar sesiones, candidatos e intérpretes que tengan asignaciones. Es una propuesta de preservación de evidencia, **no una decisión de retención aprobada**. El proceso actual de eliminación de candidato cancela sesiones y elimina el candidato en una transacción; con vínculos nuevos podría fallar. Diseñar eliminación/anónimización y conciliación explícitas, sin perder QA ni dejar datos huérfanos. No activar hasta resolver este conflicto. Tampoco autorizar TRUNCATE ni escritura directa por administradores de aplicación.
- RLS habilitada sin políticas públicas y REVOKE FROM PUBLIC y de los tres roles estándar existentes revocan grants directos, pero no eliminan permisos heredados de membresías, otros roles ni bypass de propietario. Inspeccionar roles efectivos, default ACL, membresías, grants y bypass RLS de Supabase/PostgreSQL; otorgar mínimos permisos al rol servidor solo tras revisión. Nunca exponer estas tablas a cliente o RPC público.
- El SQL no garantiza la progresión ni la aprobación QA. La futura publicación debe tomar los mismos advisory locks existentes, leer historial completo y aplicar las políticas experimentales bajo una transacción, emitir el recibo idempotente en esa misma transacción, verificar el contenido y mantener el índice parcial activo. Se necesita una estrategia adicional para impedir escritores antiguos de crear sesiones o mutar su propiedad durante un proyecto.
- El recibo de grupo y el resultado QA agregado se mantienen fuera del esquema propuesto hasta definir su semántica, versión de fórmula y política de retención. No almacenar notas duplicadas ni un estado de aprobación que pueda desviarse de la sesión.
- La reversión del borrador SQL es transaccional. Un futuro rollback de despliegue tras tener datos debe conservar los registros: desactivar rutas, restaurar código compatible, exportar/verificar evidencia y decidir explícitamente una recuperación; no ejecutar DROP CASCADE ni borrados automáticos.

### Matriz de aceptación para PostgreSQL aislado

| Caso | Resultado requerido |
|---|---|
| Sellar versión sin partes, con huecos o fuera de rango | Rechazo sin escrituras parciales |
| Mutar versión sellada, insertar/modificar/borrar parte sellada | Rechazo |
| Dos transacciones compitiendo por añadir parte y sellar | Versión consistente; probar READ COMMITTED y aislamiento superior |
| Vincular parte inexistente, digest distinto o versión no sellada | Rechazo |
| Vincular sesión a otro candidato o intérprete, candidato histórico con intérprete provisional | Rechazo salvo propiedad auténtica del candidato |
| Reutilizar sesión o asignar misma versión/parte al mismo destinatario | Rechazo de unicidad, incluida carrera concurrente |
| Dos destinatarios distintos con el mismo número/versión | Permitido si propietarios y sesiones son distintos |
| Borrar sesión/propietario vinculado o cambiar propietario por ruta antigua | Evaluar contrato de retención y guard futuro; no habilitar mientras exista vía de inconsistencia |
| Lectura/escritura con rol cliente o grants por defecto | Rechazo comprobado con roles reales de prueba |
| Migración de prueba y rollback | Sesiones antiguas e índices permanecen intactos |

La propuesta no acredita que estos casos hayan pasado. Es necesario un entorno PostgreSQL desechable, una revisión independiente y un PR separado de migración cuando se resuelvan las dependencias de producto/infraestructura.

### Validación automatizada del borrador

El workflow `Isolated sequential registry PostgreSQL` crea un contenedor PostgreSQL 16 dedicado, sin credenciales de aplicación, y ejecuta `scripts/ci/verify-roleplay-sequential-registry-postgres.sh`. Primero comprueba el rollback literal; luego sustituye únicamente el ROLLBACK final por COMMIT en una copia transmitida al contenedor desechable. Usa tablas sintéticas, el índice parcial de sesión activa y roles estándar con grants por defecto simulados. Verifica sellado, digests, unicidad, precedencia de propiedad, referencias, revocación de grants directos, compatibilidad de cambios legacy no vinculados y competencia de dos clientes por la misma asignación. No ejecuta el esquema contra producción ni usa DATABASE_URL. No acredita que la estructura real de producción, roles heredados o costes de migración estén resueltos. Pendientes: carreras sellado/inserción y propietario/vínculo bajo varios aislamientos, prueba de permisos con roles efectivos reales en copia aislada, retención y rollback con datos. La ejecución de CI debe confirmarse antes de declarar aprobadas las pruebas.

### Ampliación de concurrencia y contrato de idempotencia grupal

La ejecución 47240485797 del PR #1499 registró "Isolated sequential registry PostgreSQL checks passed." y eliminación del contenedor; su conclusión global fue cancelled, por lo que no se considera un check aprobado. La ampliación añade clientes independientes sincronizados mediante pg_stat_activity, carreras de inserción/sellado y vínculo/cambio de propietario en READ COMMITTED y REPEATABLE READ. Un rechazo por serialización es válido y exige releer bajo una nueva transacción; nunca se interpreta como éxito. Pendiente resultado de la nueva ejecución. No cubre todavía todos los órdenes de carrera, SERIALIZABLE ni la base real.

Para el futuro registro de publicaciones grupales, mantener la clave UUID por actor autenticado y un fingerprint versionado de tipo de destinatario, IDs exactos ordenados, identidad de versión y parte selladas (si aplica), digest de contenido verificado, apertura efectiva y origen de audio. No reutilizar el fingerprint del piloto individual ni inferir un grupo desde una consulta de elegibilidad. El conjunto solicitado es inmutable; cambios de selección requieren una nueva intención tras reconciliar la anterior. La consulta de elegibilidad puede cambiar y no forma parte de la identidad de reintento.

El recibo final debe contener exactamente un resultado por ID solicitado: sesión creada con vínculo de propiedad/parte confirmado, omitido por bloqueo, o no disponible. Contadores derivados, no fuentes independientes. Ninguna sesión ajena, repetida ni invitación secreta en el recibo. Un resultado sin creaciones debe quedar explícitamente distinguido de una creación exitosa. Persistir resultados y sesiones en la misma transacción que publica, con validación bajo locks de destinatario ordenados. Si se pierde la respuesta, consultar por actor y clave; nunca repetir uploads por tiempo transcurrido ni sustituir una solicitud incierta por otra clave. No tratar una reserva pendiente como rollback. Definir también una retención/reconciliación explícita, sin eliminación automática de claves o evidencia vinculada. Este apartado es diseño, no ledger implementado ni habilitado.

### Contrato ejecutable de solicitud y recibo grupal

El módulo experimental `src/lib/roleplay/group-creation-contract.ts` valida la identidad del actor y de la solicitud, normaliza IDs explícitos sin ampliarlos y calcula un SHA-256 de dominio separado del piloto individual. Reutiliza su validador de contenido mediante un subhash de ámbito fijo, sin alterar su contrato. La huella incluye modalidad, IDs ordenados, versión/parte/digest si procede, contenido canónico, origen de audio y apertura efectiva. El actor y la clave identifican el claim por separado; no son evidencia de autorización. El futuro servicio debe verificar bytes, identidad de proyecto sellado y autorización antes de invocar el módulo. No aceptar hashes declarados por cliente como prueba.

El constructor de recibos exige exactamente un resultado por destinatario solicitado, sesiones únicas y evidencia de propiedad, número de escenarios y parte coincidentes. Deriva contadores de resultados y reconstruye campos permitidos; no copia invitaciones ni secretos. NO_CREATIONS es un resultado confirmado distinto de COMPLETED. Una consulta de claim existente no permite empezar otra carga: ausencia o identidad ajena exige revisión, hash distinto es conflicto, pendiente no autoriza reintento y estados finales requieren verificar el recibo. El módulo no lee ni escribe un ledger ni certifica por sí mismo los datos del servidor. La transacción futura debe proteger propiedad y contenido, persistir resultados y vincular el claim de forma atómica. Antes de publicar, incorporar un lector de recibos que verifique estado persistido y resultados bajo snapshot consistente, y probar carreras con PostgreSQL. No conectar al endpoint existente, cambiar flags, ni ejecutar migraciones.

### Adaptador experimental del ledger grupal

El módulo server-only `group-creation-ledger.ts` incorpora INSERT ON CONFLICT DO NOTHING con clave única por actor y solicitud; solo la inserción nueva retorna un token privado de claim. Los duplicados no permiten otra carga. La finalización exige CAS sobre actor, clave, hash, identidad JSONB, token y estado pendiente; si no afecta exactamente una fila, el llamador debe abortar toda la transacción de publicación. La consulta de recibo no obtiene el token y reconstruye el resultado con evidencia de sesiones leída bajo una misma instantánea consistente. La ausencia del registro tras una respuesta incierta no autoriza una nueva carga. El adaptador no abre ni controla la transacción por sí mismo: el futuro servicio debe garantizar la atomicidad, bloqueos, autenticación y evidencia mediante lecturas reales, y nunca capturar un error de CAS para continuar el commit.

El esquema `staged-sql/roleplay-group-creation-requests.sql` termina en ROLLBACK, separa el ledger del piloto individual, incluye RLS y revocaciones directas, y protege la identidad y estado final con un trigger. Los recibos JSONB están sujetos a validación semántica de aplicación; el SQL no impone referencias individuales a sesiones ni demuestra la propiedad o todos los conteos. Antes de activar, diseñar retención/referencias normalizadas, implementar el lector de evidencia en la misma transacción, validar concurrencia y rollback en PostgreSQL desechable, permisos efectivos, reconciliación y compatibilidad de escritores. Las pruebas de este PR usan dobles de base de datos, no acreditan atomicidad real. La selección explícita también se limita al rango PostgreSQL integer positivo (1–2147483647) para evitar errores de Prisma. Sin cambios en rutas, migraciones activas, flags o producción.

### Validación PostgreSQL del ledger grupal

El workflow dedicado `Isolated group ledger PostgreSQL` utiliza exclusivamente un contenedor PostgreSQL 16 desechable, sin DATABASE_URL ni credenciales de aplicación. El script comprueba primero el ROLLBACK literal del esquema; solo para su fixture sustituye el ROLLBACK final por COMMIT. Extrae las tres sentencias SQL etiquetadas del adaptador (claim, CAS y lectura) y sustituye exclusivamente parámetros permitidos por variables psql citadas. Dos clientes independientes compiten por el mismo actor/UUID; se exige un solo ganador, y el mismo UUID para otro actor permanece aislado. Se verifica CAS de token incorrecto, rollback de sesión y recibo ante error SQL posterior, commit conjunto, recuperación después de respuesta perdida, rechazo de segunda finalización, resultado NO_CREATIONS, inmutabilidad y revocación de permisos directos estándar. Las sesiones de la prueba son sintéticas; no es una prueba end-to-end del orquestador ni del cliente Prisma real. La prueba de error demuestra rollback en PostgreSQL, no que un futuro llamador maneje correctamente todas las excepciones. No se ejecutó localmente por ausencia de PostgreSQL y Docker; CI debe confirmarlo. Pendientes: lector de evidencia real con instantánea consistente, referencia normalizada y retención, integración transaccional completa con locks de destinatario, prueba de concurrencia a nivel de servicio y permisos efectivos. El esquema sigue fuera de migraciones activas.

### Procedencia persistente de sesiones grupales — propuesta separada

`staged-sql/roleplay-group-session-provenance.sql` requiere ambos esquemas staged (proyectos y ledger), no es una migración y termina en ROLLBACK. Propone una FK desde la sesión a la clave compuesta actor/solicitud, fijada al INSERT y nunca adjuntada retrospectivamente. La unicidad por actor/clave/propietario efectivo impide dos sesiones del mismo destinatario en una solicitud. El trigger verifica claim pendiente y selección original, preservando precedencia de candidato. La finalización del ledger comprueba que las sesiones creadas enumeradas en el recibo coinciden exactamente con las sesiones de ese origen. Una restricción diferida rechaza al commit una sesión de grupo sin recibo COMPLETED. Las sesiones legacy permanecen sin origen; el publicador futuro debe insertar los campos de origen explícitamente en la transacción correcta.

**Límites y decisiones:** todavía no ejecutado en PostgreSQL ni incorporado al lector, ledger o publicador. No permite backfill de claims preexistentes: el preflight rechaza cualquier fila; antes de una migración se necesita ventana sin escritores y locks apropiados. El SQL no verifica por sí mismo token privado, autorización HTTP, bytes, versión de contenido ni resultados omitidos; el adaptador sigue siendo obligatorio y ningún escritor no autorizado debe poder establecer origen. Auditar grants de columna/tabla, roles efectivos, bloqueo y costes de ALTER TABLE; los grants de la tabla existente no se cambian. Se propone bloquear borrado de sesiones de grupo y cambio de propietario efectivo, lo que podría afectar eliminación de candidatos/intérpretes por SET NULL. Se requiere política aprobada de retención y eliminación antes de activar. No modifica reglas activas ni índices existentes.

Pruebas de aceptación pendientes en PostgreSQL desechable: sesión legacy sin origen; rechazo de asociación retroactiva, actor/clave inexistente, destinatario fuera del grupo, segunda sesión del mismo destinatario, recibo que reclame sesión legacy o de otro claim, sesión sin recibo al commit, recibo parcial o duplicado, rollback tras fallo de CAS, resultado cero creaciones, cambios de propietario y borrado, permisos y carreras de dos publicadores. No confundir esta propuesta con evidencia de ejecución.
