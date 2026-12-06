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


## Protección de la evidencia original y concurrencia

PR #1521 integrado con 5/5 workflows aprobados, incluido el registro PostgreSQL aislado. El borrador añade una marca persistente `roleplay_revision_frozen` en qa_scores que cambia en la misma transacción de la primera revisión válida. El trigger bloquea modificaciones posteriores y la reversión de la marca, y no permite cambiar datos al congelar. Se conserva la FK restrictiva. El registro toma locks en orden sesión → QA (FOR UPDATE); la marca cambia la versión de fila y no depende de consultar revisiones desde una instantánea MVCC potencialmente obsoleta. Un fallo de inserción revierte la congelación. Las notas no congeladas conservan su comportamiento. Un usuario con escritura privilegiada podría congelar anticipadamente una nota; el futuro contrato de permisos debe impedirlo.

El fixture PostgreSQL añade casos de rollback de congelación, cambios de puntuación, veredicto y marca, edición de QA no vinculada, y dos conexiones competidoras para la misma revisión. Se espera una sola revisión confirmada y conservación de la original. Pendiente CI del nuevo PR; la carrera usa READ COMMITTED y tablas sintéticas. No acredita aislamiento superior ni concurrencia con todos los escritores de producción. Auditar el orden de otros triggers (incluidas mutaciones AFTER UPDATE), roles con bypass, TRUNCATE y operaciones de retención antes de activar. La congelación propuesta abarca todos los campos de QA original, incluso metadatos; es una decisión conservadora aún sujeta a aprobación.

Sin cambios en rutas, Prisma, migraciones activas o servicios. Siguen pendientes la paridad de redondeo JS/SQL, conciliación del resultado efectivo, autorización real y rollback operativo. No instalar el esquema en producción.


## Contrato decimal versionado (experimental)

#1522 integrado tras aprobar los cinco workflows; el piloto Storage inicialmente falló al arrancar el servicio local y pasó al repetir el job. No se determinó la causa raíz. La fórmula histórica calculateRoleplayScore usa operaciones IEEE-754 y redondeo Math.round. Con dimensiones [3.57,10,7,7,7], devuelve 69.99 mientras la aritmética decimal exacta devuelve 70.00; el umbral de aprobación es 70. También existen divergencias de un centésimo lejos del umbral.

El módulo decimal-scoring.ts añade roleplay-decimal-v2, con centésimas enteras, pesos canónicos y redondeo positivo half-up. Rechaza entradas no representables con dos decimales, sin normalizar datos históricos. SQL staged y fixtures usan el mismo identificador explícito. El preview experimental requiere coincidencia de ambos cálculos tanto para el original como para la propuesta; si difieren, devuelve formula-disagreement sin autorizar cambios. No se modifican calculateRoleplayScore, las rutas activas, el umbral o notas guardadas. La fórmula SQL solo verifica el contrato decimal: no demuestra que una nota histórica se haya calculado con él ni impide por sí sola propuestas que divergen de JS. El futuro servicio deberá exigir el preview y una política de procedencia verificable.

Pruebas de seis discrepancias reproducidas, incluyendo tres cruces del umbral, valores límite, error crítico y 1001 dimensiones representables; fixtures SQL con ejemplos equivalentes. Pendiente CI. No recalificar ni migrar resultados históricos: cualquier transición futura requiere aprobación de producto/QA, recibo explícito de versión y revisión de lectores. No instalar el esquema ni desplegar.


## Verificación experimental de la nota efectiva

#1524 integrado con 6/6 workflows aprobados; actualiza cross-spawn en ambos lockfiles sin suprimir auditoría. #1523 integrado externamente; al consultar su último head, el registro PostgreSQL había pasado y cuatro workflows seguían en curso.

El helper puro qa-revision-evidence.ts reconstruye la nota efectiva a partir de una evaluación original y una cadena de revisiones ordenada, con identidad de sesión/QA, evaluador y fecha válidos, marca de congelación coherente, secuencia contigua, UUID de solicitud no repetido, separación nominal de solicitante/aprobador, razón, versión decimal y continuidad exacta de valores. Verifica los cálculos histórico y decimal y preserva el veredicto. Rechaza una cadena incompatible en vez de mostrar una nota parcial. Las pruebas cubren historial vacío, inconsistencias, identidad, secuencia, duplicados, cambios de veredicto y diferencias de fórmula.

El helper no puede acreditar que el conjunto recibido esté completo: una cadena truncada por el final puede parecer válida. El futuro adaptador debe leer todas las revisiones desde una única instantánea confiable y verificar su cardinalidad, identidad/propietario, autorización y procedencia; la marca de congelación por sí sola no demuestra completitud. No conectar a decisiones de reclutamiento, UI ni exportaciones. La identidad nominal de los actores no acredita permisos. Pendiente CI, adaptador de lectura, reconciliación de consumidores, elegibilidad y políticas de retención. Sin rutas, migraciones, cambios en notas originales o despliegue.


## Lectura consistente experimental del historial

El CI inicial de #1525 falló con TS2352 en la conversión de Object.fromEntries al tipo de puntuación. Se construyen explícitamente las cinco dimensiones tipadas; no se suprime el diagnóstico ni se añade un cast a unknown. El adaptador server-only qa-revision-read.ts lee sesión de candidato, QA y revisiones ordenadas en una sola sentencia SQL con parámetros. Cuenta y máximo de revisión se calculan independientemente del agregado limitado a 1001 filas; rechaza más de 1000, faltantes, datos nulos, sesión ausente y resultados ambiguos. No hay fallback si falta el esquema staged o falla la DB. La cifra 1000 es un límite provisional de lectura, no una cuota de escritura. No se conecta a rutas ni se modifica el resultado de reclutamiento.

El conteo comprueba completitud de las filas visibles en la misma instantánea, no demuestra que RLS o privilegios no oculten filas. Antes de activar, exigir permisos efectivos de lectura integral, identidad administrativa verificada y alcance de candidato server-side. El adaptador no realiza autenticación, no autoriza escrituras, no comprueba intentos posteriores ni elegibilidad de apertura/grupos/secuencial. Solo candidatos; intérpretes quedan fuera del alcance de esta fase. Las pruebas nuevas usan mocks; falta validar SQL exacto con PostgreSQL real y pruebas de permisos/visibilidad. Pendiente CI del nuevo head; sin migraciones ni despliegue.


## Lectura con visibilidad completa y prueba SQL exacta

#1523 confirmó finalmente 5/5 workflows aprobados. El head previo de #1525 superó calidad estática y unit/E2E; CI/CD seguía en curso al consultar. El lector añade predicados NOT pg_catalog.row_security_active para sesiones, QA y revisiones. Cuando el rol invocante está sujeto a RLS en cualquiera de las tres tablas, no devuelve un resultado verificable, aun si su política particular permite todas las filas. Si falta SELECT, el error se propaga. Esta restricción es conservadora: no concede BYPASSRLS ni eleva privilegios, ni demuestra que un rol privilegiado esté autorizado para una petición. La autorización administrativa específica sigue siendo obligatoria.

Se amplía el harness PostgreSQL 16 existente: extrae exactamente la consulta parametrizada del módulo TypeScript, comprueba el orden de parámetros y la ejecuta dentro de una función de fixture SECURITY INVOKER. Verifica la cadena confirmada de tres revisiones, puntuación original y final, propietario incorrecto, agregado truncado con conteo/máximo íntegros, rol con política RLS que solo ve la primera revisión y rol sin SELECT. Todo se ejecuta exclusivamente en el servicio desechable. El fixture no ejecuta el adaptador Prisma/TypeScript contra la base real ni acredita ACL productivas; esa integración y verificación de identidad continúan pendientes. No se modifica el esquema staged ni se conceden permisos en producción. Pendiente CI del nuevo head; mantener freeze.


## Piloto Prisma y corrección del harness

El head 54ca092 de #1525 pasó calidad estática; el workflow PostgreSQL falló por SyntaxError en Python al generar los marcadores de parámetros. Se corrige la extracción con chr(36), y las aserciones JSON usan IS DISTINCT FROM para rechazar valores ausentes/nulos. El error ocurrió antes de ejecutar el lector y no acredita un fallo SQL funcional.

Se añade un piloto Vitest del adaptador Prisma real, habilitado exclusivamente con CI, GITHUB_ACTIONS y ROLEPLAY_ISOLATED_QA_REVISION_PILOT. Usa host loopback, puerto fijo, base y credenciales sintéticas del servicio desechable, sin DATABASE_URL ni singleton productivo. Comprueba identidad de base, decodificación real de arrays/JSON/fechas, historial completo (80→96), propietario incorrecto, sesión ausente, QA de producción y evaluación sin revisión. Verifica que el original y el número de revisiones no cambian. El workflow prepara el cliente Prisma y usa los mismos fixtures del harness SQL; no ejecuta migraciones ni db push.

Pendiente CI de ambos pilotos. Las tablas son sintéticas, no certifican el esquema completo de producción ni permisos de un rol de aplicación. El piloto Prisma usa el propietario de la base de prueba; el harness SQL cubre la política parcial y la ausencia de SELECT con un rol no privilegiado. No autoriza escrituras ni despliegue.


## Preparación de la siguiente rectificación

#1525 integrado externamente; su head final 4e20cc9 aprobó 4/4 workflows, incluidos el harness SQL y el piloto Prisma del lector. El head final de #1523 aprobó 5/5. Se evita duplicar el lector ya incorporado.

El helper puro qa-revision-prepare.ts verifica la cadena, calcula la revisión siguiente contra la última nota efectiva (no contra la nota original si ya existen revisiones), comprueba versión esperada, identidad, UUID, actores nominalmente distintos y contexto de elegibilidad, y construye la fila propuesta en centésimas enteras. Vuelve a validar la cadena hipotética con la nueva fila. No muta los datos de entrada, ni autoriza escritura o cambio de etapa. Rechaza un UUID repetido en el historial local, sin tratarlo como éxito de idempotencia. Rechaza preparar la revisión 1001 para no exceder el límite provisional del lector. La cuota debe unificarse y garantizarse en el servicio transaccional antes de activarse.

Las pruebas cubren primera y segunda revisión, solicitud duplicada, revisión obsoleta, no-op respecto a nota efectiva, contexto no verificado, actores, discrepancia de fórmula, cambio de veredicto e historial inválido o fuera del límite. Pendiente CI. El helper exige una instantánea completa y actores/contexto establecidos de forma independiente en servidor; todavía no se conecta al lector ni acredita la identidad, permisos, ausencia de intentos posteriores o unicidad global del UUID. Falta construir el adaptador transaccional con controles de elegibilidad, permisos específicos, recuperación de recibo idempotente, y reconciliación de consumidores antes de permitir escrituras. No instalar SQL staged ni desplegar.


## Composición server-only del lector y preparador

#1526 integrado con 4/4 workflows aprobados. Se reutiliza una única consulta SQL de qa-revision-read.ts y un snapshot privado verificado para preparar una propuesta a partir de la nota efectiva. La API de lectura existente conserva su respuesta y no expone el historial crudo. El límite de 1000 revisiones comparte constante con el preparador. La función readAndPrepareRoleplayQaRevision rechaza una sesión solicitada distinta del ámbito establecido por servidor antes de consultar, y exige el mismo QA y revisión esperada mediante el preparador. No admite historial ni puntuación anterior aportados por el navegador. No se ha modificado el SQL exacto ni sus parámetros.

Las pruebas cubren composición de una sola sentencia, ámbito incorrecto, historial truncado, conflicto de revisión, actores/contexto inválidos y propagación de errores DB. Se amplía el piloto Prisma existente para preparar la cuarta revisión sintética (96 a 98) y comprobar que la original y las tres revisiones existentes permanecen intactas. Pendiente CI; el fixture sigue siendo sintético.

El nuevo helper es interno y experimental. El ámbito de candidato, contexto de elegibilidad y actores se reciben como argumentos del servidor; todavía no se acredita su origen ni se derivan de identidad administrativa o filas bajo locks. La lectura consistente no garantiza elegibilidad después de la consulta; no persistir la propuesta ni exponerla en rutas hasta implementar autorización específica, comprobaciones de procedencia, locks de destinatario y revalidación transaccional, unicidad global y recibo idempotente. Sin cambios productivos, migraciones o despliegue.


## Elegibilidad persistida de la rectificación

#1527 integrado con 4/4 workflows aprobados, incluido piloto Prisma. Se añade qa-revision-eligibility.ts: consulta sesión EVALUATED del candidato exacto, apertura explícitamente falsa, ausencia de otro intento con fecha posterior o igual (empates o fechas desconocidas se rechazan), referencias bulk en audio base de sesión/escenario y coherencia de columnas y tablas staged. Si el registro secuencial existe exige visibilidad íntegra y ausencia de asignación. Si el ledger grupal existe pero no están ambas columnas de procedencia, se rechaza conservadoramente. No se deduce ausencia de apertura de un campo faltante. RLS activa en las tablas consultadas bloquea el resultado; no se elevan permisos.

La composición prepareScopedQaRevisionPreview deriva el contexto en servidor y llama al lector/preparador dentro de una transacción RepeatableRead. El ámbito de candidato y los dos actores siguen siendo argumentos que un llamante autorizado debe establecer; no hay ruta pública ni autenticación/permiso específico todavía. La instantánea no es un lock de escritura: un intento posterior puede aparecer después de leer. Antes de persistir, verificar todas las rutas de creación con un lock de destinatario común, revalidar aplicación/identidad/eligibilidad, comprobar UUID global y conciliación de lectores. La detección de referencia bulk es una defensa de namespace, no un validador completo de URL ni prueba de procedencia histórica.

Pruebas unitarias de contexto, visibilidad, columnas parciales, rechazo de intentos posteriores y composición transaccional. Piloto Prisma ampliado con fixtures sintéticos de sesión reciente y antigua, apertura explícita y rechazo de propietario ajeno. Pendiente CI del nuevo PR. No se ejecutan migraciones productivas, escrituras de QA ni despliegues; la autorización y persistencia siguen deshabilitadas.


## Autorización específica del actor administrativo

#1528 integrado; PostgreSQL/piloto Prisma, calidad estática y unit/E2E aprobados. El pipeline general seguía en ejecución en la comprobación inicial. Se reutiliza requireRole('ADMIN') de Auth.js, que comprueba ID inmutable y rol vigente. El helper server-only authorizeQaRevisionActor verifica además el permiso dedicado en un registro SQL staged con un único deber por identidad RBAC: solicitar o aprobar. Reconsulta rol ADMIN, exige visibilidad completa de ambas tablas, y rechaza ausencia o ambigüedad de permisos. No recibe IDs de actor del cliente ni concede permisos a partir de correo o metadata. La tabla propuesta comienza vacía, con RLS y revocaciones explícitas; termina en ROLLBACK. No instalarla en producción.

Pruebas unitarias de autorización, rol incorrecto, ausencia de permiso, función distinta, fallo de autenticación y DB; el harness PostgreSQL aislado ejecuta el SQL exacto de consulta, verifica restricciones, permisos vacíos iniciales, democión, RLS y separación de deberes. Pendiente CI. Los fixtures son sintéticos. No acredita dos personas diferentes si existen cuentas múltiples para una persona; el alcance inicial se limita a identidades Auth.js RBAC, no a equivalencias entre proveedores.

La comprobación identifica exclusivamente al actor actual; no constituye evidencia de una aprobación realizada ni vincula la autorización a una propuesta concreta. Falta registrar solicitud inmutable, aprobación autenticada sobre su contenido exacto, revalidar ambos permisos bajo locks al persistir, auditar concesión/revocación y retención de permisos, reconciliar lectores y establecer alcance por candidato. No hay rutas ni asignaciones de permisos reales, escrituras QA, migraciones activas o despliegue. Mantener congelación operativa.


## Solicitudes inmutables y aprobación vinculada al contenido

#1529 integrado con 5/5 workflows aprobados; #1528 confirmó 4/4. El nuevo SQL staged roleplay-qa-correction-approvals.sql depende de los registros staged de revisiones y permisos. Define una solicitud inmutable con UUID, identidad de sesión/candidato/QA, revisión esperada, solicitante, motivo, versión y valores exactos anteriores/propuestos. El trigger deriva un digest SHA-256 de representación JSON PostgreSQL versionada, reemplaza cualquier digest aportado al insertar y comprueba el alcance y permiso vigente del solicitante. La aprobación referencia mediante FK el UUID, solicitante y digest exacto de esa solicitud, exige una identidad distinta y permiso vigente de aprobación, y solo admite una aprobación por solicitud. Ambos registros rechazan actualización y borrado; las tablas comienzan vacías, con RLS y revocaciones.

El digest es un token de revisión emitido por DB, no una firma, secreto ni prueba de consentimiento. No calcularlo desde JavaScript: una futura UI debe mostrar el contenido obtenido del servidor y devolver el token correspondiente al acto autenticado. La aprobación no ejecuta una rectificación; el registro de revisiones existente no exige todavía la FK hacia estos artefactos. Los triggers verifican IDs y permisos actuales, no autentican por sí mismos al llamante ni sustituyen el control de alcance por candidato. Una solicitud puede quedar obsoleta, cambiar de propietario la sesión, o revocarse el permiso antes de la finalización; se exige revalidación de ambos actores, contexto, contenido, revisión y UUID bajo locks en la futura transacción. Falta definir caducidad, rechazo, cancelación, auditoría/retención y política de borrado. No conceder permisos directos de escritura a clientes.

El harness desechable prueba rollback, ACL/RLS, alcance, digest incorrecto, solicitante incorrecto, permiso ausente, autoaprobación tras cambio de deber, duplicado, inmutabilidad y conservación de nota/revisiones originales. Pendiente CI; no prueba todavía concurrencia de aprobación y revocación ni integración Auth.js/Prisma de los nuevos artefactos. No instalar SQL staged, fusionar durante freeze ni desplegar.


## Barrera de finalización vinculada a aprobación

#1530 integrado con 5/5 workflows aprobados. El SQL staged roleplay-qa-finalization-binding.sql añade una FK de revisión a aprobación y un trigger previo al guard de cadena existente. Exige coincidencia exacta de UUID, sesión, QA, propietario actual, versión esperada + 1, solicitante, aprobador, motivo, fórmula, dimensiones, notas y error crítico. Comprueba el digest aprobado contra la solicitud inmutable. Bloquea la sesión y vuelve a comprobar ambos roles ADMIN y deberes bajo locks SHARE hasta finalizar la transacción; el guard previo del registro comprueba continuidad y congela QA. El rollout rechaza cualquier registro de revisiones no vacío: no legitima retrospectivamente revisiones sin aprobación.

El harness aislado comprueba rechazo de instalación con historial previo; después prueba la barrera dentro de una transacción revertida sobre un registro sintético vacío, con una sesión sin revisión. Cubre solicitudes inexistentes/no aprobadas, contenido alterado, aprobador incorrecto, propietario cambiado, rol/deber revocado, inserción válida, duplicado y conservación de QA original. El rollback restaura los fixtures anteriores para el piloto Prisma. Se amplían paths del workflow para todos los esquemas staged. Pendiente CI.

La barrera SQL no es un servicio autenticado ni una autorización para activar. No verifica elegibilidad completa, intentos posteriores, paridad JS/SQL, caducidad o cancelación; tampoco resuelve recibo idempotente ni conciliación de todos los lectores. Deben probarse orden de locks y carreras con escritores/gestores de permisos, incluyendo revocación concurrente y roles efectivos. No conceder INSERT directo a clientes. No instalar, modificar datos productivos ni desplegar; mantener freeze.


## Congelación únicamente después de insertar

#1531 integrado con 5/5 workflows aprobados. La revisión del contrato de reintentos identificó un riesgo en el esquema staged: un trigger BEFORE INSERT puede congelar el QA original aunque INSERT ... ON CONFLICT DO NOTHING omita la fila por un UUID global duplicado de otra sesión. Se mantiene la validación y los locks de sesión/QA en BEFORE, y la congelación pasa a AFTER INSERT, que solo se ejecuta para una fila realmente insertada. Se verifica el resultado de la actualización y se incorpora un guard AFTER UPDATE para comprobar la fila final después de otros triggers BEFORE UPDATE. Un fallo revierte la revisión y la modificación original.

El harness desechable añade un UUID duplicado entre dos sesiones con QA válido: la inserción omitida debe dejar la segunda nota sin congelar y sin revisión. También simula un trigger BEFORE UPDATE posterior que altera la nota durante la congelación y comprueba el rollback íntegro. El nuevo trigger de congelación queda sin EXECUTE público ni de los roles de cliente. Pendiente CI; las pruebas previas de finalización y concurrencia se conservan.

Esta corrección no implementa recuperación de recibo idempotente, ni certifica todos los triggers productivos, escrituras múltiples, aislamiento superior o carreras con revocaciones de permisos. Antes de activar se requiere auditar los triggers reales, orden de locks y escritores, verificar finalización concurrente, autorización y conciliación de lectores. Sin migraciones activas, permisos nuevos, rutas o despliegue. Mantener freeze.


## Recuperación de recibos de finalización sin repetir escrituras

#1532 integrado con 5/5 workflows aprobados. La función SQL staged read_qa_revision_receipt es SECURITY INVOKER y de solo lectura. Exige UUID, sesión, candidato actual, digest exacto, aprobación correspondiente, contenido idéntico de la revisión, QA congelado y aprobador original con rol ADMIN y deber de aprobación vigente. Rechaza visibilidad RLS parcial y no concede EXECUTE a clientes. El recibo representa la revisión histórica, no la calificación efectiva actual. Una aprobación sin revisión no devuelve recibo.

El helper server-only readFinalizedQaRevisionReceipt valida parámetros, autentica al actor con authorizeQaRevisionActor, consulta el recibo y valida su forma. No recibe identidad del aprobador desde el cliente, ni ejecuta una nueva inserción. El ámbito de sesión/candidato debe ser autorizado independientemente por el llamante. Se eligió restringir la recuperación al aprobador original todavía autorizado; no se exige que el solicitante conserve su permiso para consultar un acto histórico. No es una política de acceso general a auditoría. No se expone en rutas.

Se añaden pruebas unitarias y casos SQL del harness desechable: aprobación pendiente, recuperación repetida, ámbito/digest/actor incorrectos, deber revocado, ACL y conservación de la nota original. Pendiente CI. Las pruebas SQL se ejecutan dentro de una transacción revertida, no demuestran recuperación después de pérdida de respuesta de una transacción confirmada desde otra conexión. Falta probar ese escenario, carreras concurrentes, integrar finalización autenticada, autorización por candidato, conciliación de lectores y política de cancelación/caducidad. Sin migraciones activas ni despliegue; mantener freeze.


### Corrección de autorización de recibos detectada por CI

El primer head de #1533 falló en el harness PostgreSQL (run 47591385568, error Receipt scope or actor check failed). En la función SQL read_qa_revision_receipt, el argumento actor_id comparte nombre con la columna p.actor_id: PostgreSQL puede resolver la referencia no cualificada como columna, haciendo que la comparación a.approved_by=actor_id no compruebe el argumento del invocante. Se sustituyen todas las referencias a argumentos en el cuerpo por parámetros posicionales $1 a $5, sin modificar firma ni consulta Prisma. Las pruebas negativas ahora identifican cada fallo por separado y añaden un administrador distinto con deber approve y actor nulo. El control SQL debe denegar ambos, incluso si el llamante ya superó una comprobación genérica de permisos. El PR permanece experimental y no se ha instalado en producción. Pendiente CI del nuevo head; no avanzar a pruebas de recuperación tras commit entre conexiones hasta validar esta regresión.


## Recuperación tras commit y conexiones independientes

#1533 integrado con 5/5 workflows aprobados tras corregir el sombreado de parámetros SQL. Se añade un harness independiente que instala los cuatro esquemas staged en una segunda base sintética del mismo contenedor PostgreSQL desechable, exclusivamente bajo CI/GITHUB_ACTIONS, tras comprobar la identidad y fixture de la base de mantenimiento. No usa URLs externas ni altera los fixtures del piloto Prisma. La base se elimina al finalizar.

El piloto comprueba que una aprobación sin revisión y una inserción revertida no producen recibo ni congelación. Una conexión escritora registra la revisión y mantiene locks mientras una segunda conexión verifica ausencia de recibo no confirmado; una revocación competidora debe fallar por lock_timeout (SQLSTATE 55P03). Tras commit se descarta la respuesta de la escritora y nuevas conexiones recuperan el mismo recibo exacto, incluso después de un intento duplicado rechazado. Comprueba una única revisión, nota original congelada sin alteración y denegación del recibo tras revocar el deber de aprobación.

Pendiente CI del nuevo head. La sincronización usa pg_stat_activity y una espera acotada del escritor; prueba READ COMMITTED, no todos los niveles de aislamiento ni todos los órdenes de locks. Es una simulación de pérdida de respuesta, no una prueba de transporte de una API real. No cubre todavía la carrera inversa (revocación primero), autenticación del servicio de finalización, locks de destinatario, idempotencia integral o reconciliación de consumidores. No habilitar ni desplegar.


## Revocación concurrente antes de la finalización

#1534 integrado con 4/4 workflows aprobados. Se amplía el piloto de la segunda base desechable con una sesión nueva y dos carreras READ COMMITTED: cambio del deber del aprobador y democión del rol ADMIN del solicitante. Una conexión inicia la revocación y conserva su lock; otra intenta finalizar una solicitud previamente aprobada. Se exige observar el bloqueo real mediante pg_blocking_pids y, tras el commit de la revocación, el rechazo SQLSTATE 23514 por falta de permiso vigente. Los rechazos deben dejar cero revisiones para la solicitud, QA original sin congelar y ningún recibo. El harness restaura exclusivamente los permisos sintéticos y comprueba que una nueva finalización válida funciona sin cambiar el recibo de la otra sesión.

Pendiente CI. No cambia el contrato SQL ni habilita una ruta o servicio de escritura. Las pruebas se limitan a dos órdenes de revocación bajo READ COMMITTED, en fixtures mínimos, y no resuelven la política de reautorización después de una revocación real (el restablecimiento es solo de prueba). Falta integrar la autenticación, locks de destinatario, ciclo de vida de solicitudes y conciliación de consumidores. Mantener freeze; sin migraciones activas ni despliegue.


## Cancelación y ciclo de vida de solicitudes

#1535 integrado con 4/4 workflows aprobados, incluidas las carreras de revocación en orden inverso. Se añade una fila interna de ciclo de vida por solicitud (open, cancelled, finalized), inicializada únicamente después de insertar la solicitud. La cancelación es un evento inmutable separado y solo admite el solicitante original con permiso request y rol ADMIN vigentes, digest coincidente y propiedad actual. Puede retirar una solicitud ya aprobada pero no aplicada. No puede retirar una revisión finalizada. Los eventos de cancelación y revisión actualizan el estado únicamente en AFTER INSERT; se comprueba que la transición parte de open. La aprobación exige estado open y la recuperación exige finalized. Se preservan los registros de solicitud y aprobación originales.

Los locks de sesión y ciclo de vida serializan cancelación y finalización; la fila de ciclo de vida cambia de versión, evitando depender exclusivamente de una consulta de ausencia de cancelaciones bajo snapshots antiguos. Las tablas adicionales tienen RLS y revocaciones, sin concesiones directas de UPDATE. El futuro servicio debe impedir escrituras directas del estado y auditar roles efectivos, funciones y triggers. No se ha certificado el comportamiento de todos los niveles de aislamiento. El piloto añade cancelación de una solicitud previamente aprobada, rechazo de actor/digest ajeno, inmutabilidad, denegación de nueva aprobación/finalización y preservación de recibos ya emitidos. Se ajusta la expectativa de rechazo de duplicados por estado cerrado. Pendiente CI.

Decisión provisional: solo el solicitante original puede cancelar, y una solicitud finalizada exige un nuevo procedimiento de rectificación, no cancelación retroactiva. Falta política de rechazo y caducidad, prueba de carreras cancelación/finalización en ambos órdenes y bajo aislamiento superior, autenticación del acto, autorización por candidato, permisos mínimos del servicio y reconciliación. No instalar SQL staged, modificar datos productivos ni desplegar.


## Carreras entre cancelación y finalización

#1536 integrado con 5/5 workflows aprobados. Se amplía el piloto PostgreSQL desechable con cuatro casos independientes: cancelación primero y finalización primero, cada uno con competidor READ COMMITTED y REPEATABLE READ. Un lock consultivo exclusivo de prueba mantiene la transacción ganadora sin confirmar mientras pg_blocking_pids verifica que la competidora está realmente bloqueada. Antes del commit, una tercera conexión debe ver estado open y ausencia de recibo. Tras liberar el lock, se exige rechazo 23514 para READ COMMITTED o 40001 para REPEATABLE READ, sin permitir que ambas operaciones confirmen.

Cada caso comprueba exactamente un estado terminal, cardinalidades de revisión y cancelación, nota original intacta, congelación únicamente al finalizar, aprobación preservada y recibo estable o ausente según corresponda. También verifica que los recibos de sesiones anteriores no cambien. El control de sincronización no forma parte del esquema ni del servicio productivo. Se incorpora limpieza de conexiones del piloto para evitar bloqueos de CI ante fallos.

Pendiente CI del nuevo head. Son pruebas de PostgreSQL con fixtures sintéticos; no cubren SERIALIZABLE, la autenticación de una API, el bloqueo compartido por todos los escritores de destinatario ni el ciclo de vida de rechazo/caducidad. No se cambia lógica productiva ni se concede autorización para instalar los esquemas. Mantener freeze.


## Caducidad de solicitudes y aprobaciones

#1537 integrado con 4/4 workflows aprobados. Se incorpora una ventana provisional de 24 horas exactas, desde la creación de la solicitud y no desde la aprobación. El servidor PostgreSQL sobrescribe created_at y expires_at, y vincula ambos instantes a la huella qa-correction-request-v2 mediante segundos epoch. La aprobación sobrescribe approved_at con el reloj de DB después de adquirir locks y rechaza solicitudes vencidas. La finalización vuelve a comprobar expires_at después de comprobar permisos y en AFTER INSERT, tras los locks de QA y antes de completar la transición. No se renueva el plazo ni se modifica la solicitud inmutable. Se utiliza clock_timestamp(), no el reloj congelado al inicio de la transacción. El plazo se comprueba al aceptar la escritura, no al COMMIT posterior; se requieren transacciones breves y límites de tiempo en el servicio futuro.

La caducidad es derivada del reloj, no un estado persistido automáticamente: una solicitud vencida sin aplicar permanece open internamente, pero no puede aprobarse ni finalizarse; el solicitante aún puede cancelarla. Los recibos históricos finalizados se conservan aunque el plazo original haya vencido. El piloto desechable sustituye la función de duración por cinco segundos solo dentro de una transacción revertida y comprueba timestamps de cliente ignorados, aprobación y finalización vencidas, ausencia de efectos parciales, recibo histórico y cancelación. Se conserva el valor de 24 horas al finalizar. Pendiente CI.

Decisión provisional sin política empresarial definitiva: 24 horas desde solicitud. Falta aprobar duración y política de renovación, rechazo, visualización del estado derivado, pruebas de vencimiento mientras se espera un lock y permisos mínimos. No hay migración activa, endpoint ni despliegue. No usar el fixture corto fuera de CI. Mantener freeze.


## Rechazo administrativo inmutable

El PR #1538 superó PostgreSQL y calidad estática; el piloto Storage registró un fallo de arranque del servicio local en el trabajo provider, antes de sus pruebas, mientras guarded y group aprobaron. Se solicitó reejecutar el trabajo fallido. Esta rama depende del head 0af09806924456a26b528581d6da2b8bb34cd36c de #1538; no se debe integrar por separado antes de validar e integrar la dependencia.

Se incorpora el estado terminal rejected y un evento inmutable con UUID, digest de solicitud, solicitante, revisor independiente, razón y reloj de DB. Solo el revisor con rol ADMIN y deber approve vigente puede rechazar una solicitud abierta, no aprobada y no vencida, verificando propiedad y QA actuales. El rechazo no modifica nota, solicitud o aprobación original. Una aprobación confirmada no puede sustituirse por rechazo; el solicitante conserva su mecanismo de cancelación antes de finalizar. La aprobación cambia la versión de la fila interna en AFTER INSERT aun si el estado continúa open, para evitar que una transacción REPEATABLE READ con snapshot anterior ignore una aprobación concurrente. Se conserva el orden de locks de sesión/ciclo de vida/permisos cuando corresponde. RLS, revocaciones y pruebas aisladas de identidad, digest, aprobación previa, timestamp, inmutabilidad, estado terminal, ausencia de cambios QA y conservación de recibos.

Política provisional: el rechazo no equivale a cancelar una aprobación ni permite revertir revisiones finalizadas. No se concede al revisor una nueva función de revocación general. Pendiente CI de la rama dependiente y carreras aprobación/rechazo, rechazo/cancelación y vencimiento durante locks; no se ha probado la autorización por candidato ni la autenticación de los actos a través de una API. Sin migraciones activas, nuevos permisos productivos ni despliegue. Mantener freeze.


## Integración de rechazo en main y concurrencia de decisiones

#1538 confirmó 5/5 workflows, incluido el piloto Storage reejecutado. #1539 confirmó 2/2 workflows de su rama dependiente y se fusionó en ella, no en main. Se verificó que los cuatro archivos afectados en main d4503b1 eran idénticos a los del head de #1538 y se recuperaron las versiones exactas de #1539 en una rama nueva desde main, sin sobrescribir cambios posteriores. Esta integración sustituye la dependencia entre ramas ya cerradas.

El piloto PostgreSQL reutiliza el gate consultivo y la detección de bloqueos reales para añadir cuatro carreras aprobación/rechazo, en ambos órdenes y con competidor READ COMMITTED o REPEATABLE READ. Se exige 23514 (solicitud cerrada o aprobación existente) o 40001, respectivamente. Verifica una sola decisión, estado open si aprobada o rejected si rechazada, ninguna cancelación, revisión, congelación ni recibo para esas solicitudes, y recibos históricos intactos. El cambio de versión de lifecycle tras aprobación es objeto de la carrera con snapshot antiguo. No se cambia el mecanismo de sincronización ya validado.

Pendiente CI de la integración y las cuatro carreras nuevas. No habilita el servicio de persistencia ni prueba vencimientos durante locks, SERIALIZABLE o autorización de la API. Mantener freeze: sin instalación de esquemas, despliegue, cambios productivos o fusión automática.
