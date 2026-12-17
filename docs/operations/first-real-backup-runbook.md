# Primer respaldo real — procedimiento controlado

**Estado: REVIEW_ONLY / no autorizado.** Este procedimiento no descongela producción, no configura un proveedor, no habilita cron y no sustituye aprobación independiente. No ejecutar automáticamente. Las pruebas sintéticas y los hashes de archivos no acreditan recuperación real.

## 1. Condiciones y evidencia

Usar una estación Linux de confianza fuera del VPS, checkout limpio del SHA aprobado, almacenamiento local cifrado, umask 077 y directorios privados separados para exportación, inventarios, claves públicas, paquetes y evidencia. No guardar estos datos dentro del checkout, Actions, issues o chats. El operador mantiene los registros y credenciales en un repositorio privado separado. La clave privada de recuperación queda fuera de la estación de exportación, con custodio independiente y ensayo previo de recuperación.

Registrar los doce controles aceptados por scripts/ops/review-first-backup-readiness.py:

| Control | Evidencia mínima antes de solicitar autorización |
|---|---|
| operator_and_window | Operador responsable, revisión independiente y ventana de ejecución delimitada |
| approved_project_and_data_scope | Identidad exacta del proyecto, esquemas, roles, extensiones, objetos y exclusiones aceptadas |
| postgres_read_role_and_tls | Cliente compatible con versión del servidor, CA revisada, conexión TLS verify-full y permisos de lectura suficientes; comprobar cobertura y restricciones RLS |
| storage_read_scope_and_inventory | Cuenta autenticada con SELECT autorizado, inventarios completos e independientes; no relajar políticas ni utilizar service_role |
| consistent_export_window | Coordinación documentada de escrituras y operaciones de audio; no suspender servicios sin aprobación separada |
| private_encrypted_workspace | Directorios 0700, archivos 0600, presupuesto de disco, acceso limitado y disposición segura de temporales |
| independent_destination_and_access | Destino realmente independiente, montaje identificado, acceso recuperable, privacidad y presupuesto aprobados |
| recovery_key_custody_and_trial | Fingerprint validado por canal independiente, clave privada separada, ensayo previo con material sintético |
| synthetic_rehearsal | CI exitoso para SHA exacto y revisión de diario reciente del orquestador |
| isolated_restore_target | Destino descartable sin acceso a producción, compatible con versiones, roles y extensiones |
| resource_budget_and_abort_plan | Límites de tiempo, espacio, tráfico, carga y responsable de detener el proceso |
| incident_freeze_and_external_deploy_containment | Estado comprobado de Auto Deploy externo, acceso de emergencia, congelación intacta |

Usar referencias opacas EV-... a evidencia privada, no secretos ni URLs. Las fechas deben provenir de comprobaciones reales, no de una plantilla rellenada automáticamente. El revisor valida formato y vigencia de declaraciones, no autenticidad. No convertir un resultado DECLARATIONS_COMPLETE en autorización.

## 1.1 Plan único de presupuestos (revisión previa)

Crear un JSON privado 0600, propietario del operador, sin enlaces, fuera del checkout. Campos exactos de esquema 1:

| Campo | Contenido |
|---|---|
| schema | Entero 1 |
| project, source_sha | Identidad aprobada del proyecto y SHA de código |
| created_at, expires_at | UTC YYYY-MM-DDTHH:MM:SS+00:00; ventana máxima 24 horas |
| directories | Objeto con workspace, package, external: rutas absolutas canónicas existentes |
| budgets | Objeto con database_bytes, storage_bytes, object_bytes, package_bytes, reserve_bytes: enteros |
| storage_timeout_seconds | Entero 1 a 900 |

No incluir credenciales, tokens, inventarios ni llaves. Revisar con el reloj UTC de la estación:

       python3 scripts/ops/review-backup-plan.py --plan "$BACKUP_PLAN" --project "$PROJECT" --source-sha "$SOURCE_SHA"

El revisor usa las comprobaciones de capacidad existentes y solo genera stage_budget_arguments si la estimación es suficiente. Conservar privadamente plan_sha256, fecha de expiración y resultado; el digest corresponde al JSON canónico, no autentica al operador. Usar los argumentos de presupuesto generados para PostgreSQL, Storage, empaquetado y copia, y comprobar manualmente las rutas del mismo plan. No usar eval ni ejecutar fragmentos como comandos. Repetir revisión antes de autorizar y ante cambios de rutas, cifras, ventana o espacio disponible. execution_arguments_verified permanece false: esta herramienta no verifica los argumentos de invocaciones posteriores, no reserva recursos y no autoriza ni realiza exportaciones.

## 1.2 Comparar argumentos antes de cada etapa

Conservar el digest PLAN_SHA256 obtenido de la revisión independiente del plan. Antes de cada una de las cuatro operaciones, comparar el comando propuesto, como lista de argumentos separados (sin eval ni comandos concatenados). Ejemplo de PostgreSQL:

       python3 scripts/ops/review-backup-stage-arguments.py --plan "$BACKUP_PLAN" --project "$PROJECT" --source-sha "$SOURCE_SHA" --expected-plan-sha "$PLAN_SHA256" --stage postgres -- bash scripts/ops/export-postgres-backup.sh "$EXPORT_DIR" "$SERVICE_FILE" "$PASS_FILE" "$SERVICE" "$MAX_DUMP_BYTES" CONFIRMAR_EXPORTACION_LECTURA

Para las demás etapas usar storage, package o external_copy y el comando correspondiente de la sección 2, exactamente en el orden documentado. Usar rutas absolutas canónicas existentes para los archivos/directorios, sin enlaces; el paquete de origen de la copia debe ser un hijo directo del directorio de paquetes. Los archivos de conexión y lectura deben ser privados, regulares, no vacíos y sin enlaces duros. No pasar sus contenidos.

Exigir PROPOSED_ARGUMENTS_MATCH; cualquier otro resultado detiene la preparación. Se comprueban digest, vigencia, capacidad actual (conservadoramente se vuelve a exigir el presupuesto completo, incluso si ya hay archivos generados), rutas, límites, proyecto Storage y sintaxis de los argumentos. No se verifican el contenido de credenciales, el servidor configurado en libpq, el fingerprint aprobado, el digest del paquete real ni el checkout efectivo. Esas comprobaciones siguen siendo independientes. Si falta capacidad no reducir presupuestos para forzar el resultado; detenerse y revisar. El comparador no ejecuta ni intercepta los comandos posteriores, no prueba que se hayan utilizado los mismos argumentos, y no autoriza una operación. Registrar el resultado privadamente, conservar autorización separada y repetir la comprobación si cambia cualquier argumento.

## 1.3 Invocación manual vinculada del cifrado y la copia

Solo después de autorización independiente y del control de alcance, usar la entrada manual run-reviewed-offline-backup-stage.py para package y external_copy. No admite PostgreSQL ni Storage ni encadena etapas. Requiere Linux fuera de CI, checkout limpio del SHA aprobado, declaraciones de preparación vigentes, digest del plan, confirmación explícita y comprobación inmediata de argumentos. Ejemplo de cifrado:

       python3 scripts/ops/run-reviewed-offline-backup-stage.py --plan "$BACKUP_PLAN" --project "$PROJECT" --source-sha "$SOURCE_SHA" --expected-plan-sha "$PLAN_SHA256" --evidence "$EVIDENCE" --stage package --confirm CONFIRMAR_ETAPA_OFFLINE_REVISADA -- bash scripts/ops/package-encrypted-backup.sh "$EXPORT_DIR" "$PACKAGE_DIR" "$PUBLIC_GPG_HOME" "$RECIPIENT_FINGERPRINT" "$MAX_PACKAGE_BYTES"

Para external_copy, sustituir la etapa y utilizar exactamente el comando de copia de la sección 2 tras el separador --. La entrada ejecuta una sola operación con los mismos argumentos comparados y entorno local limitado; no usarla como prueba de autorización. Las declaraciones no se autentican, el plan no valida el contenido de credenciales o la custodia, y el control de checkout no detecta archivos ignorados ni cambios concurrentes posteriores. Mantener checkout, directorios y llavero bajo control exclusivo y herramientas del sistema confiables. El plan debe seguir vigente al iniciar; no limita la duración completa de la operación ni reserva recursos. Los exportadores directos siguen disponibles y no están interceptados. Ante error, revisar evidencia y archivos parciales en privado; no reintentar automáticamente. Los comandos directos de la sección 2 para cifrado y copia describen los argumentos de la entrada vinculada.

### Ensayo sintético de la entrada vinculada

CI ejecuta run-reviewed-offline-backup-stage.roundtrip.test.py con un checkout Git temporal, declaraciones ficticias, dos archivos pequeños de prueba, llaves OpenPGP efímeras y un destino temporal en /dev/shm de dispositivo distinto. Comprueba el bloqueo por digest/argumentos incorrectos o checkout sucio, cifrado y copia reales, relectura, fallo de descifrado con clave pública, recuperación con custodio sintético y rechazo de sobrescritura. El ensayo llama a la función interna bajo control de prueba; no deshabilita la prohibición de usar la CLI productiva desde CI. Se simula solo la disponibilidad de los clientes PostgreSQL no utilizados y se exige capacidad real de los directorios de prueba, incluida la reserva estimada. Si la estación no dispone de esos recursos, el ensayo falla; no reducir el umbral ni utilizar un destino real. El dispositivo temporal no acredita independencia física; los archivos de entrada no son exportaciones válidas ni la recuperación de sus bytes demuestra una restauración de PostgreSQL o Storage real.

## 1.4 Revisión offline de entradas de exportación

Antes de habilitar una entrada de ejecución vinculada para PostgreSQL y Storage, revisar sus entradas aprobadas mediante review-backup-export-inputs.py. Conserva las comprobaciones del plan y argv. Exige un SHA-256 independiente de los bytes del archivo libpq (PostgreSQL) o inventario previo (Storage). En PostgreSQL exige además SHA-256 de la CA previamente revisada. No calcular estos valores de nuevo para aceptar cambios sin revisión.

       python3 scripts/ops/review-backup-export-inputs.py --plan "$BACKUP_PLAN" --project "$PROJECT" --source-sha "$SOURCE_SHA" --expected-plan-sha "$PLAN_SHA256" --expected-input-sha "$SERVICE_SHA256" --expected-ca-sha "$CA_SHA256" --stage postgres -- bash scripts/ops/export-postgres-backup.sh "$EXPORT_DIR" "$SERVICE_FILE" "$PASS_FILE" "$SERVICE" "$MAX_DUMP_BYTES" CONFIRMAR_EXPORTACION_LECTURA

Perfil piloto estricto: una sección [SERVICE], seis líneas clave=valor (host, port, dbname, user, sslmode, sslrootcert), ASCII, sin espacios, comentarios, opciones adicionales, contraseñas ni duplicados. host=db.PROJECT.supabase.co, port=5432, dbname=postgres, sslmode=verify-full, usuario dedicado revisado, CA local en ruta absoluta canónica privada. No acepta pooler, hostaddr ni múltiples destinos. Si la conexión directa no está disponible desde la estación, detener el piloto y revisar una alternativa separada; no modificar red ni comprar complementos automáticamente. Referencia: https://supabase.com/docs/guides/database/connecting-to-postgres.

Para Storage usar --stage storage, --expected-input-sha con el digest del inventario y omitir --expected-ca-sha; pasar el comando documentado de Storage después de --. Se valida el inventario y el tamaño TAR previsto con las funciones del exportador, sin leer claves ni tokens. Exigir EXPORT_INPUTS_MATCH. El informe no autentica el servidor, la CA, el usuario, permisos, inventario completo o alcance, ni realiza conexión o ejecución. La revisión solo corresponde a los bytes leídos en ese momento; mantener archivos quiescentes y revisión independiente. Los comandos de exportación existentes siguen sin interceptarse. No ejecutar contra producción hasta autorización separada, ensayo aislado y revisión del mecanismo vinculado.

## 1.5 Entrada manual vinculada de exportación

Solo después de autorización independiente y de completar las revisiones previas, usar run-reviewed-backup-export-stage.py para una sola etapa postgres o storage. No admite cifrado, copia, restauración, reintentos ni encadenamiento. Reutiliza la estación Linux fuera de CI y entorno limitado de la entrada offline. Exige confirmación específica, dos comprobaciones del checkout limpio, declaraciones, plan, argumentos y digests de entradas, y vigencia inmediatamente antes de iniciar el exportador.

       python3 scripts/ops/run-reviewed-backup-export-stage.py --plan "$BACKUP_PLAN" --project "$PROJECT" --source-sha "$SOURCE_SHA" --expected-plan-sha "$PLAN_SHA256" --expected-input-sha "$SERVICE_SHA256" --expected-ca-sha "$CA_SHA256" --evidence "$EVIDENCE" --stage postgres --confirm CONFIRMAR_EXPORTACION_VINCULADA_REVISADA -- bash scripts/ops/export-postgres-backup.sh "$EXPORT_DIR" "$SERVICE_FILE" "$PASS_FILE" "$SERVICE" "$MAX_DUMP_BYTES" CONFIRMAR_EXPORTACION_LECTURA

Para Storage usar --stage storage, --expected-input-sha con digest del inventario, omitir --expected-ca-sha y pasar el comando Storage de la sección 2 después de --. La entrada no cambia los argumentos revisados (excepto resolver el intérprete y script a rutas fijas). No usa eval. Los exportadores conservan sus propias comprobaciones.

Las comprobaciones de bytes no constituyen una instantánea: mantener entradas, checkout y directorios quiescentes bajo control exclusivo hasta terminar; no autentican permisos, TLS remoto, inventario completo ni declaraciones. Los scripts directos siguen disponibles y no están interceptados; las líneas directas de la sección 2 describen los argumentos de la entrada vinculada. No usar esta entrada como autorización. Pruebas de la entrada solo con mocks; antes de un primer uso real se requiere ensayo integrado aislado y aprobación independiente.

### Ensayo de integración de exportadores

CI ejecuta el guard interno con checkout temporal real, revisores reales, clientes PostgreSQL simulados (sin conexión) y transporte HTTP Storage simulado en el proceso de prueba. Comprueba rechazo de digests modificados, publicación de archivos, presupuesto TAR, hash independiente y rechazo de sobrescritura. No ejecuta la CLI operativa desde CI. Los clientes simulados no acreditan TLS libpq, un dump válido ni restauración de PostgreSQL; el transporte simulado no acredita autenticación remota ni cobertura real. Mantener pendiente el ensayo con servidores aislados y la autorización independiente.

### Ensayo PostgreSQL real con TLS aislado

CI ejecuta verify-postgres-export-tls-isolated.sh dentro de la imagen PostgreSQL 16 verificada por digest, con red none, sin puertos publicados y únicamente el exportador original montado en solo lectura. El hostname ficticio se resuelve a loopback. Crea CA y certificado efímeros, clúster descartable y lector sintético; comprueba TLS verify-full, transacción de lectura, ausencia de permisos de escritura, rechazo de CA/hostname incorrectos, límite de bytes, publicación exclusiva y restauración transaccional de un dump real con comparación de filas, propietario, restricciones y ACL. No utiliza claves ni servidores reales, no ejecuta la entrada vinculada completa en el clúster y no acredita TLS, permisos, compatibilidad, alcance o restauración de producción. OpenSSL y clientes PostgreSQL deben existir en la imagen de ensayo; ante falta de herramientas, fallar sin instalar paquetes ni acceder a red.

### Ensayo Storage HTTPS aislado

CI ejecuta export-storage-backup.https.test.py como usuario no privilegiado en un namespace de red nuevo con solo loopback. Verifica aislamiento antes de abrir sockets; genera CA y certificados efímeros y ejecuta el exportador original con HTTPS real, cambiando solamente la resolución del hostname ficticio a un puerto loopback. Comprueba CA y hostname, encabezados y ruta esperados, rechazo de redirecciones, errores HTTP, rangos, codificación inesperada, tamaño incorrecto y corrupción, verificación independiente de hash y publicación exclusiva. No se usa transporte HTTP simulado ni se deshabilita TLS. El servidor es una fixture local, no una instancia Supabase: no acredita JWT real, políticas, cobertura de inventarios, permisos de producción ni restauración real. Si no se puede aislar la red o ejecutar como usuario no privilegiado, fallar; no usar una alternativa con red externa.

### Ensayo sintético de recuperación de las cuatro etapas

El workflow aislado repite los exportadores PostgreSQL TLS y Storage HTTPS aprobados y conserva únicamente sus archivos sintéticos verificados en directorios temporales privados del runner. backup-full-chain.test.py combina el dump PostgreSQL real y TAR Storage real, cifra con llaves efímeras, copia a un dispositivo distinto (/dev/shm), verifica digest, descifra desde la copia y compara bytes e inventarios. verify-recovered-backup-chain.sh restaura exclusivamente el dump recuperado en un segundo clúster PostgreSQL 16 sin red externa, comprueba filas, propietario, ACL y restricciones activas. Los directorios se eliminan al terminar y no se publican artefactos. Los handoffs opcionales de los ensayos solo se utilizan con fixtures de CI; no exportar credenciales ni llaves. Storage HTTPS, cifrado y copia pasan por las funciones internas de los guards reales usando el mismo checkout Git temporal, declaraciones sintéticas y digest de un único plan, creado antes de Storage. La prueba inyecta solo el lanzamiento en proceso de la CLI Storage original y la resolución loopback/CA efímera de la fixture; preserva TLS real y comprobaciones reales de capacidad. Rechaza digest incorrecto del inventario y del plan y presupuestos incorrectos antes de lanzar. Simula disponibilidad local de clientes PostgreSQL no utilizados. No habilita CLI operativa desde CI ni vincula todavía el dump PostgreSQL generado en el contenedor al guard online de ese mismo plan. No restaura objetos a Supabase; la fixture HTTP no es Supabase. Un dispositivo distinto temporal tampoco prueba independencia física. No sustituye autorización ni respaldo/recuperación real.

## 2. Secuencia manual, solo después de autorización separada

Las variables indicadas son nombres simbólicos que el operador debe definir localmente; no utilizar valores ficticios contra producción. Revisar el código y los argumentos en el SHA aprobado. No ejecutar toda la secuencia como un script desatendido.

1. Ejecutar el ensayo sintético y el revisor de salud en el mismo directorio privado de control. Confirmar que las ocho etapas finalizaron. Verificar también los checks de main correspondientes al SHA. Una ejecución sintética reciente no prueba la existencia de un respaldo real.
2. Revisar las declaraciones mediante:

       python3 scripts/ops/review-first-backup-readiness.py --evidence "$EVIDENCE" --project "$PROJECT" --source-sha "$SOURCE_SHA" --as-of "$(date -u +%Y-%m-%dT%H:%M:%S)+00:00"

   Antes de solicitar autorización, definir un único conjunto local de presupuestos de bytes: MAX_DUMP_BYTES, MAX_STORAGE_TAR_BYTES, MAX_STORAGE_OBJECT_BYTES, MAX_PACKAGE_BYTES y RESERVE_BYTES. Usar el mismo MAX_PACKAGE_BYTES para cifrado y copia externa. Revisar capacidad con los directorios reales, privados y ya existentes:

       python3 scripts/ops/review-backup-capacity.py --workspace "$EXPORT_DIR" --package "$PACKAGE_DIR" --external "$EXTERNAL_DIR" --database-bytes "$MAX_DUMP_BYTES" --storage-bytes "$MAX_STORAGE_TAR_BYTES" --object-bytes "$MAX_STORAGE_OBJECT_BYTES" --package-bytes "$MAX_PACKAGE_BYTES" --reserve-bytes "$RESERVE_BYTES"

   Conservar privadamente el resultado y comprobar declared_byte_budgets contra los argumentos de cada etapa. Exigir CAPACITY_ESTIMATE_SUFFICIENT, reserva mínima de 256 MiB por dispositivo, presupuesto de paquete mayor que la suma de los dos presupuestos de exportación y destino en dispositivo distinto. Revisar además capacidad para inventarios, llavero, evidencia, cuotas y otros consumos no incluidos; definir STORAGE_TIMEOUT_SECONDS entre 1 y 900 y el plazo global de la ventana. No hay reserva real ni vinculación automática entre la revisión y las ejecuciones: cualquier cambio de presupuesto o ruta exige una nueva revisión antes de continuar. No reutilizar cifras de una revisión anterior como espacio disponible actual.

   Detenerse ante bloqueo o evidencia no autenticada. Obtener autorización explícita del operador y revisión independiente para la ventana y el alcance reales.
3. Capturar el inventario previo desde una fuente autorizada independiente. Debe contener proyecto, bucket, nombre, tamaño exacto y SHA-256 de origen cuando exista. Incluir objetos de todos los buckets dentro del alcance acordado, revisar versiones y metadatos necesarios. No usar el resultado de la descarga como inventario de origen.
4. Exportar PostgreSQL con servicio libpq y archivo de contraseña privado revisados. No pasar contraseñas por argumentos, historial o variables heredadas. Verificar que el servicio apunta al proyecto autorizado. No modificar políticas ni aumentar permisos para superar errores.

       bash scripts/ops/export-postgres-backup.sh "$EXPORT_DIR" "$SERVICE_FILE" "$PASS_FILE" "$SERVICE" "$MAX_DUMP_BYTES" CONFIRMAR_EXPORTACION_LECTURA

   Definir MAX_DUMP_BYTES como presupuesto explícito de 1 a 8589934592 bytes, coherente con la revisión de capacidad y el presupuesto del paquete. El límite duro por archivo se aplica a pg_dump mediante prlimit en Linux. No limita el total de todos los archivos, ni reserva espacio ni evita escrituras concurrentes de otros procesos. La interfaz anterior sin presupuesto se rechaza.

   El archivo custom de pg_dump no constituye por sí solo una copia integral de Supabase. Revisar por separado roles globales, ACL, extensiones, Auth, configuración y secretos recuperables por canales seguros. La [documentación de Supabase](https://supabase.com/docs/guides/platform/backups) distingue exportación lógica y objetos Storage. Si se requiere una cobertura diferente, revisar el procedimiento soportado por el proveedor antes de continuar. No declarar éxito por un simple pg_restore --list.
5. Descargar los objetos autorizados. Clave publicable y JWT de la cuenta de lectura en archivos privados; no compartirlos ni copiar el token a CI.

       python3 scripts/ops/export-storage-backup.py --dest "$EXPORT_DIR" --project "$PROJECT" --inventory "$BEFORE" --publishable-key-file "$PUBLIC_KEY_FILE" --access-token-file "$ACCESS_TOKEN_FILE" --max-archive-bytes "$MAX_STORAGE_TAR_BYTES" --max-object-bytes "$MAX_STORAGE_OBJECT_BYTES" --timeout-seconds "$STORAGE_TIMEOUT_SECONDS" --confirm CONFIRMAR_EXPORTACION_LECTURA

   Los tres límites son obligatorios: presupuesto TAR completo (hasta 2 GiB + 64 MiB), objeto temporal individual (hasta 256 MiB) y plazo cooperativo (1 a 900 s). Alinear los dos presupuestos de bytes con la revisión de capacidad. El exportador calcula cabeceras, manifiesto y relleno antes de descargar; rechaza escrituras que exceden el presupuesto. El plazo se comprueba entre operaciones; no es un límite duro de espera de DNS, red o disco. No sustituye cuota de disco, reserva de espacio ni supervisión externa.

   Capturar después un segundo inventario independiente y comprobar ambos:

       python3 scripts/ops/verify-storage-backup.py --archive "$EXPORT_DIR/storage.tar" --before "$BEFORE" --after "$AFTER" --project "$PROJECT"

   Una coincidencia de tamaños no demuestra identidad de contenido. Sin hashes independientes o una ventana consistente demostrada, etiquetar la copia con su limitación y no acreditar recuperación integral. No hay snapshot atómico entre PostgreSQL y Storage.
6. Empaquetar con el fingerprint revisado y clave pública disponible localmente:

       bash scripts/ops/package-encrypted-backup.sh "$EXPORT_DIR" "$PACKAGE_DIR" "$PUBLIC_GPG_HOME" "$RECIPIENT_FINGERPRINT" "$MAX_PACKAGE_BYTES"

   MAX_PACKAGE_BYTES es obligatorio (1 a 8589934592 bytes) y debe coincidir con el presupuesto aprobado, incluyendo sobrecarga de cifrado. El límite duro por archivo se aplica al proceso de cifrado mediante prlimit; timeout de 15 minutos para GnuPG, con escalado después de 10 segundos. No garantiza un plazo total para las comprobaciones, TAR, disco bloqueado o suma de archivos. No constituye una cuota ni reserva espacio. La interfaz anterior sin presupuesto se rechaza.

   Registrar el directorio de paquete devuelto y comprobar SHA256SUMS, COMPLETE y digest por un canal independiente de confianza. El cifrado no autentica por sí solo el origen. No almacenar el fingerprint privado ni la clave privada en el repositorio; el fingerprint público puede mantenerse en la evidencia privada.
7. Verificar el montaje independiente y copiar el paquete cifrado, nunca las exportaciones en claro:

       python3 scripts/ops/copy-encrypted-backup.py --source "$BUNDLE" --dest "$EXTERNAL_DIR" --expected-sha256 "$EXPECTED_DIGEST" --max-bytes "$MAX_PACKAGE_BYTES" --confirm CONFIRMAR_COPIA_CIFRADA_EXTERNA

   El límite de bytes de la copia es obligatorio y coincide con MAX_PACKAGE_BYTES; el copiador rechaza un origen mayor antes de reservar destino y comprueba el límite durante lectura, escritura y relectura. Es un límite lógico del archivo cifrado, no una cuota total ni un plazo duro de I/O. La interfaz anterior sin presupuesto se rechaza. Confirmar relectura, digest y marcador exacto. Un dispositivo diferente no garantiza independencia física. Ante fallo, preservar el directorio incompleto para revisión; no sobrescribir ni reintentar automáticamente.
8. Registrar evidencia privada: identidad de proyecto y SHA, alcance, tiempos de inicio/fin, inventarios, límites, digest cifrado, destino, resultado de copia, operador/revisor y discrepancias. Catalogar como copy_verified únicamente si se comprobó la copia, no como restauración verificada. Los catálogos e inventarios contienen información privada y no deben publicarse. Mantener protegida esta primera copia; no autorizar vencimientos ni eliminación.

## 3. Ensayo de recuperación independiente

Recuperar la copia desde el destino externo en una estación aislada y comprobar el digest obtenido del registro independiente. El custodio utiliza la clave privada bajo su procedimiento; no exponerla al exportador. Revisar el contenido del TAR antes de procesarlo; no extraer archivos no confiables. Restaurar únicamente en un destino descartable expresamente aprobado y sin conectividad a producción. Usar herramientas compatibles con el servidor original y evaluar el soporte de esquemas administrados de Supabase antes de proceder.

Comprobar datos, esquema, roles/ACL, restricciones, extensiones y referencias de aplicación según el alcance; restaurar objetos mediante API soportada en Storage aislado, no por escritura directa de storage.objects. Comparar inventarios, tamaños, hashes disponibles, acceso permitido y denegado, y relaciones con metadatos. Probar una muestra de los flujos críticos sin notificaciones reales ni credenciales productivas. Registrar tiempos de recuperación observados y divergencias. No declarar restauración completa hasta revisión independiente de estos resultados.

## 4. Puntos de parada

Detener el proceso ante permisos insuficientes, alcance incompleto, cambio de SHA o proyecto, inventarios divergentes, CA/TLS incorrectos, clave no recuperable, recursos insuficientes, destino no independiente, archivos corruptos, pérdida de acceso o evidencia ambigua. Preservar evidencias privadas, proteger temporales y escalar a operaciones. No eliminar respaldos, restaurar en producción, cambiar RLS, rotar credenciales sin procedimiento separado ni disparar webhooks de despliegue. Revisar [congelación de Easypanel](easypanel-incident-freeze.md).

Este documento es una guía de revisión; no hay autorización ni ejecución implícitas.
