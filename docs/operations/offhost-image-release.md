# Imágenes Docker fuera del VPS — procedimiento preparado, NO habilitar despliegue

## Objetivo y estado

Mientras Easypanel y SSH no estén verificados, **no construir imágenes dentro del VPS** y no reactivar sus webhooks, migraciones ni Auto Deploy. La congelación de producción de #751 permanece activa. Este repositorio prepara un workflow separado, estrictamente **manual**, que compila **un componente cada vez en un runner hospedado por GitHub**, sin conexión de administración con Easypanel ni modificaciones a la base de datos de producción.

**Este workflow no publica ni despliega nada automáticamente.** Su modo inicial `build-only` crea una imagen dentro del runner desechable. `publish-ghcr` es una decisión explícita e independiente que almacena una imagen etiquetada por SHA en GitHub Container Registry; **publicar en GHCR no equivale a desplegarla en Easypanel**.

## Preparación para cuando se restablezca el control del servidor

1. Recuperar el acceso al proveedor/VPS mediante consola fuera de banda o soporte; inspeccionar causas de pérdida de SSH, OOM, memoria, disco, proxy y el histórico de Easypanel. Deshabilitar temporalmente **Auto Deploy nativo** antes de cualquier merge posterior.
2. Aprobar el PR del workflow con sus checks verdes; revisar costes de runners y almacenamiento GHCR. No utilizar un runner `self-hosted` de la misma máquina de producción.
3. Configurar como **secrets de Actions a nivel de repositorio** los valores exclusivamente públicos de compilación del frontend: `RELEASE_NEXT_PUBLIC_SUPABASE_URL`, `RELEASE_NEXT_PUBLIC_SUPABASE_ANON_KEY`, `RELEASE_NEXT_PUBLIC_API_URL` y, si aplica, `RELEASE_NEXT_PUBLIC_APP_ROLE`. Validar que correspondan al entorno autorizado. El contexto `secrets` reduce la exposición accidental en los logs antes del validador; no convierte entradas públicas en credenciales privadas aptas para Docker ni garantiza enmascarar valores transformados. No existe fallback a `vars`; los valores previamente configurados solo como variables deben revisarse y volver a configurarse con los nombres indicados como secrets antes de habilitar el workflow. API y worker reciben entradas públicas vacías y no dependen de ellas. **No introducir `DIRECT_URL`, service-role, tokens de HappyScribe, URLs secretas del webhook o credenciales de base de datos en build args.**
4. En Actions, abrir **Prepare Docker image off-VPS (manual; no deploy)**, seleccionar exactamente uno de `frontend`, `api` o `worker`; mantener `build-only` durante la primera comprobación. Seleccionar `CONFIRMO_COMPILACION_FUERA_DEL_VPS` después de revisar el origen y la identidad del commit.
5. Para almacenar la imagen sin desplegar, elegir explícitamente `publish-ghcr`. La acción usará el `GITHUB_TOKEN` limitado al job de publicación y creará una etiqueta `sha-<commit completo>-run-<id>-attempt-<número>` para **ese** componente e intento. Las etiquetas GHCR no son necesariamente inmutables: una vez publicada, inspeccionar su **digest `sha256:`** y fijar ese digest en una futura configuración de release.
6. Antes de cambiar a imágenes precompiladas en Easypanel, confirmar políticas de acceso a GHCR (si son privadas, permisos del pull token), mapeos de puerto, variables runtime, certificados, health checks, recursos CPU/RAM, rollback y SHA real. Preparar backup y ventana de mantenimiento.
7. Rehabilitar los despliegues únicamente a través de una revisión separada y controlada. **No** convertir un `docker push` a GHCR en un webhook POST automático de Easypanel. Esperar salud y confirmación de cada componente antes de seguir.

## Restricciones técnicas verificables

- Workflow solamente con `workflow_dispatch`; sin `push`, `pull_request` ni `schedule`.
- Solo acepta ejecución de `main` tras confirmación explícita; el script rechaza cualquier runner que no sea `github-hosted`.
- Antes de cualquier `docker build`, verifica por API autenticada de GitHub que `main` todavía apunta al SHA del evento y que el CI/CD principal, calidad estática, E2E aislado, PostgreSQL de archivado, PostgreSQL de transcripciones, PostgreSQL de biblioteca Roleplay, diagnóstico seguro de logs y restauración sintética PostgreSQL del **mismo SHA**, con evento `push`, estén `completed/success`. Si faltan evidencias, una prueba está pendiente o la API falla, se bloquea la operación sin construir nada.
- Para el modo `publish-ghcr`, comprueba nuevamente el SHA y los ocho workflows **después de compilar e inmediatamente antes de autenticar/publicar**. El token solo requiere `actions: read` / `contents: read` para la consulta; el permiso `packages: write` se mantiene exclusivamente en el job de publicación.
- `build-only` conserva `contents: read` y `actions: read`, sin acceso de escritura al registro.
- `publish-ghcr` se autentica a `ghcr.io` exclusivamente y no llama SSH, panel ni servicios de producción.
- Solo imágenes etiquetadas con `sha-<SHA>-run-<id>-attempt-<número>`, jamás `:latest`. La identificación final de despliegue requiere digest. Un intento nuevo no reutiliza la etiqueta de uno anterior.
- Se verifican estas propiedades con `scripts/ci/build-image-offhost.test.mjs`, integrado en `Validate & Test`.

## Limitación crítica

El workflow **no resuelve un VPS caído**. Con la protección activa y el SSH perdido, la única vía de recuperación del panel y la máquina es el proveedor/console fuera de banda o soporte. Tampoco existe confirmación desde aquí de que Easypanel haya desactivado su Auto Deploy nativo. No activar el workflow, ni siquiera en modo `build-only`, ni configurar una publicación nueva mientras esa incertidumbre persista. Los checks verdes no sustituyen la aprobación operativa del SHA exacto mediante `OFFHOST_RECOVERY_APPROVED_SHA`. La aprobación de compilación no autoriza por sí misma publicar ni desplegar. Los PR de endurecimiento posteriores deben quedar en borrador hasta verificar el Auto Deploy externo.


## Validación de entradas públicas

Antes de consultar la aprobación o invocar Docker, el builder frontend valida localmente los formatos: orígenes HTTPS sin usuario, contraseña, query, fragmento o rutas distintas de `/`; clave Supabase `sb_publishable_` o JWT legacy con formato canónico, HS256 y claim `role=anon`; rol público opcional limitado a un identificador corto. Rechaza claves privadas reconocibles, JWT privilegiados y entradas malformadas sin reproducir valores. No verifica firma del JWT, titularidad del origen ni validez de la clave; estos requisitos siguen siendo responsabilidad del operador. Un valor público sintácticamente válido no autoriza un despliegue. Las pruebas usan exclusivamente datos sintéticos. La congelación permanece activa.


## Comprobaciones especializadas en la aprobación

Además de los tres workflows generales, la barrera de aprobación exige `completed/success` del último resultado de `recruitment-archive-postgres.yml`, `transcription-postgres.yml`, `roleplay-library-topics-postgres.yml`, `safe-build-log-summary.yml` e `isolated-candidate-backup-restore.yml` para cada push del SHA exacto de main. Se eliminan los filtros por rutas únicamente en push a main; los PR conservan sus filtros. Si falta una ejecución (incluyendo retraso en su creación), o si su último resultado es pendiente, fallido, cancelado u omitido, la compilación y publicación se bloquean. No se sustituyen resultados por éxitos anteriores ni resultados de PR. Se añade coste de cinco workflows aislados por push a main; no se amplían permisos ni se introduce acceso a producción. Los SHA históricos sin los ocho resultados no satisfacen este contrato. Se conserva la congelación y no se modifica la configuración de Easypanel. No usar este gate para declarar credenciales rotadas o despliegue autorizado.


## Exclusiones del contexto Docker

El `.dockerignore` común excluye archivos `.env*` y formatos PEM/KEY/P12/PFX en la raíz y subdirectorios. No excluye el certificado público `certs/prod-ca-2021.crt` utilizado por los tres componentes. El pipeline valida estas reglas mediante Docker Buildx con un contexto temporal, un Dockerfile `FROM scratch`, salida local y datos totalmente sintéticos. Rechaza overrides de `.dockerignore` específicos de los tres Dockerfiles hasta revisión explícita. No construye imágenes de la aplicación ni usa secretos o recursos de producción. Esta defensa reduce el riesgo de copiar archivos privados conocidos; no detecta secretos embebidos en código o con nombres arbitrarios y no corrige los argumentos sensibles que un panel externo pueda imprimir. Mantener la congelación y rotar las credenciales expuestas antes de reactivar despliegues.


## Integridad del contexto antes de construir

El builder verifica el SHA de HEAD y exige ejecutar desde la raíz física de un checkout limpio. La comprobación incluye cambios staged/unstaged, archivos no rastreados e ignorados, y estado de submódulos; cualquier fallo de Git o evidencia de suciedad bloquea la operación con código fijo, sin imprimir rutas ni contenidos. Es una defensa adicional para un runner hospedado y checkout fresco, no un aislamiento frente a un runner comprometido, cambios concurrentes o secretos ya rastreados en Git. Las pruebas usan un repositorio temporal sintético, sin red ni Docker. Mantener la congelación de producción y las medidas de rotación de credenciales.


## Autorización operativa separada para recuperación

Ambos jobs manuales (`build-only` y `publish-ghcr`) bloquean el inicio antes del checkout y de las entradas de compilación si la variable de repositorio `OFFHOST_RECOVERY_APPROVED_SHA` no coincide con el SHA del evento. La variable no contiene secretos; el runner recibe únicamente el resultado booleano de la comparación. No configurarla durante la congelación sin comprobar y documentar contención de Auto Deploy externo, tratamiento de credenciales expuestas, acceso administrativo seguro y plan de recuperación. Un operador autorizado debe revisar y registrar la decisión para el SHA exacto, y retirar la aprobación cuando cambie el estado del incidente. Una revisión nueva requiere una aprobación nueva. Esta autorización es una declaración operativa, no una verificación independiente de rotación, del VPS ni una aprobación de despliegue; los ocho checks de CI y los controles de publicación siguen siendo obligatorios. No asumir que retirar una variable cancela ejecuciones ya iniciadas: cancelar manualmente las ejecuciones afectadas y verificar el registro antes de reintentar. No se establece esta variable mediante este PR.

## Evidencia obligatoria de restauración antes de compilar

El ensayo sintético de respaldo/restauración se incorpora como octavo requisito del SHA exacto de main. El workflow de restauración ejecuta en cada push a main; en PR conserva filtros específicos, incluyendo el gate y sus pruebas. Un resultado de PR, de otra revisión, omitido, pendiente, fallido o ausente no puede sustituir el resultado requerido. La aprobación operativa OFFHOST_RECOVERY_APPROVED_SHA sigue siendo independiente y no se establece en este cambio. No se añade ninguna operación de producción; una restauración sintética exitosa no acredita respaldos reales, permisos, Storage, ni permite descongelar despliegues. Los SHA anteriores sin las ocho evidencias quedan bloqueados por este contrato cuando se usa el gate actualizado.

## Identidad de publicación y preparación de rollback por componente

Antes de autenticarse en GHCR y nuevamente antes de docker push, el publicador exige que la referencia coincida exactamente con el repositorio del evento, componente seleccionado, SHA de main, ID de ejecución e intento. El comprobante posterior vuelve a validar esa identidad y compara los dos digests existentes. El resumen incluye componente, SHA, ejecución, intento y referencia inmutable. No acredita por sí solo que el contenido de la imagen sea correcto ni que el runtime la esté ejecutando.

### Matriz de actualización (propuesta, NO-GO de producción)

| Componente | Servicio Easypanel | Comprobaciones de compatibilidad antes de cambiar | Validación tras cambio autorizado |
| --- | --- | --- | --- |
| API | interpreters-api | Contrato HTTP con frontend actual y candidato, esquema existente, configuración privada runtime, imagen por digest | /health, /api/version según contrato real, pruebas de lectura y autenticación autorizadas |
| Frontend | interpreters | Contrato HTTP con API actual y candidata, parámetros públicos de build, sesión, permisos y configuración runtime | Versión efectiva, navegación autenticada, acceso administrativo y candidato, consola sin secretos |
| Worker | roleplay-audio-worker | Contrato de trabajos y estados con ambos productores, almacenamiento y permisos, idempotencia, drenado y recuperación | Identidad real de proceso/imagen, cola sin trabajos huérfanos, prueba sintética autorizada |

Antes de autorizar una ventana, guardar para cada servicio la referencia exacta del digest anterior y candidato, SHA, ejecución de publicación, configuración runtime versionada por referencia privada (no valores), arquitectura, puertos, límites, método de verificación, responsable y evidencia de disponibilidad de la imagen anterior. Un SHA mostrado por Easypanel no equivale a un digest recuperable. No sustituirlo por latest, una etiqueta mutable o una reconstrucción no verificada. Si no hay imagen previa recuperable, definir y ensayar otra estrategia de recuperación antes de cualquier cambio.

Probar primero en un entorno representativo desechable, incluyendo combinaciones de versiones vieja/nueva y rollback con el esquema que realmente existirá. El orden API → frontend → worker es solo una hipótesis de ensayo, no una secuencia aprobada: invertirla o exigir cambio coordinado si los contratos, claves o trabajos no admiten coexistencia. No activar nuevas funcionalidades o cambios de esquema incompatibles hasta confirmar todos los consumidores. Coordinar pausa/drenado del worker si el cambio puede afectar trabajos en curso; no cancelar ni reencolar automáticamente.

En una futura ventana específicamente aprobada, cambiar como máximo un componente por vez cuando se haya probado coexistencia; comprobar salud, identidad y contratos antes del siguiente. Ante error o identidad incierta detener el avance, conservar evidencia y evaluar retorno a su referencia anterior solo si el esquema y las credenciales siguen siendo compatibles. No restaurar toda la base para revertir una imagen ni reutilizar credenciales revocadas. Si no hay rollback seguro, mantener la contención y escalar al responsable. Las modificaciones y migraciones de producción, publicación, aprobación operativa y descongelación requieren decisiones separadas.

Estado de la revisión: referencias de runtime efectivas, digests anteriores recuperables, contención de Auto Deploy externo, compatibilidad real, respaldo de producción y tratamiento de credenciales aún no acreditados. La presente matriz es un procedimiento de preparación y no autoriza ninguna operación.

## Identidad offline de frontend y API

Las imágenes finales del frontend y API incorporan un manifiesto independiente en /opt/interpreters-build-revision.json con componente, SHA de compilación y SHA-256 del archivo de entrada (server.js o dist/server.js). El verificador contrasta también el manifiesto de compilación existente de la API. Los metadatos y el verificador son propiedad de root y no permiten escritura al usuario de servicio. Sin SHA válido la identidad no puede verificarse; no se modifica el contrato HTTP de versiones ni el comando de arranque.

El constructor manual fuera del VPS comprueba la imagen exacta de cada componente después de construirla y antes de que el workflow pueda publicar: sin red, sin pull, filesystem de solo lectura, credenciales runtime vacías y entrada Node exclusiva del verificador. El CI principal añade la comprobación offline a su imagen API ya construida; el frontend tiene ensayos sintéticos del verificador y del contrato Dockerfile, no una nueva construcción Docker completa en CI. No se añade una compilación redundante. El build manual frontend debe pasar su propia comprobación antes de publicar.

El hash cubre solo el archivo de entrada, no los chunks Next.js, módulos API, dependencias ni todo el filesystem. No acredita la procedencia del builder, la firma de una imagen, la identidad del runtime ni la compatibilidad entre versiones. El endpoint frontend sigue dependiendo de variables runtime; no confundirlo con esta evidencia de imagen. CI pendiente; no se habilita publicación, migración, despliegue ni rollback, y la contención externa sigue sin confirmarse.

## Integridad del árbol compilado

El manifiesto offline incorpora ahora compiledTreeSha256, fileCount y totalBytes. Alcance frontend: server.js, .next/BUILD_ID, .next/server y .next/static; API: dist completo (incluido build-revision.json). Se ordenan nombres, se incluyen tipos, rutas relativas y hashes de contenidos con registros de longitud delimitada; se leen bloques de 64 KiB. Se rechazan enlaces simbólicos, archivos especiales, raíces con tipo incorrecto, archivos ausentes, cambios observables durante lectura y límites excedidos (100000 nodos, profundidad 64, 128 MiB por archivo, 2 GiB en total). Los metadatos anteriores sin el hash de árbol no pasan esta comprobación. El manifiesto permanece fuera del árbol en /opt; no se imprimen nombres de archivos, contenidos o hashes durante el verificador. CI ensaya el artefacto standalone real ya compilado después de copiar sus recursos estáticos, además de la imagen API existente y casos sintéticos de modificación, adición, eliminación, renombrado y symlinks. No se añade otra construcción Docker frontend.

El alcance no incluye node_modules, public, otros manifiestos Next, Prisma, certificados, cachés runtime ni todo el filesystem. No constituye una instantánea atómica ante escritores concurrentes, una firma de procedencia, ni prueba de identidad o compatibilidad de producción. Usar exclusivamente en el contexto offline de una imagen recién compilada, sin montajes productivos. El worker sigue verificando su bundle único. CI pendiente; congelación preventiva y contención externa sin verificar.

## Comprobante de publicación recuperable

Solo el job manual publish-ghcr conserva publication-receipt.json como artefacto de Actions, con nombre por componente, SHA, run ID e intento, y retención solicitada de 90 días (sujeta a la política del repositorio). El documento versionado se genera exclusivamente después de validar contexto, etiqueta, recibo docker push y digest consultado en GHCR. Incluye referencia inmutable, digest, SHA, componente, repositorio y ejecución; deploymentAuthorized y rollbackAuthorized siempre false. No contiene logs, tokens, configuración ni secretos. La escritura local es exclusiva y falla si existe el archivo. Si falla la generación o subida del artefacto después del push, la imagen puede haber quedado publicada: inspeccionar el registro antes de cualquier nuevo intento, no repetir automáticamente.

La evidencia no es una firma ni una certificación de procedencia, no demuestra que el digest siga disponible ni que el runtime lo ejecute. Antes del vencimiento, un operador debe conservar una copia en un registro privado de recuperación y verificar acceso, digest y restauración aislada. No se crean artefactos de publicación en build-only. Las pruebas usan datos sintéticos. No se cambia la congelación, autorización de recuperación ni disparadores manuales. CI pendiente.

## Revisión independiente de comprobantes recuperados

inspectRecoveryReceipt(receipt, expected) en scripts/ci/recovery-receipt-evidence.mjs contrasta un documento ya parseado con seis campos obtenidos de evidencia independiente: repository, component, buildId, runId, runAttempt y digest. El operador no debe derivar expected del propio comprobante. Requiere formato canónico, claves exactas de datos propias, esquema v1, etiqueta y referencia por digest reconstruidas, y ambos indicadores de autorización en false. Solo devuelve REVIEW_ONLY o UNRESOLVED; registryAvailabilityVerified, provenanceVerified, deploymentAuthorized y rollbackAuthorized siempre false. No devuelve datos del documento. Las pruebas utilizan el productor real con valores sintéticos y sustituciones autoconsistentes de cada campo.

Este validador no descarga artefactos, no verifica firmas, permisos, vigencia del registro, ni la autenticidad de expected; tampoco analiza el JSON crudo ni detecta claves duplicadas perdidas por el parser. La revisión posterior debe comprobar origen del artefacto y ejecución aprobada por canales independientes, disponibilidad por digest, esquema/configuración y restauración aislada. No usar datos no autenticados como autorización. CI pendiente; congelación y contención externa sin cambios.

## Comprobación explícita de visibilidad del manifiesto por digest

Desde una estación de operación autorizada fuera del VPS, con Docker Buildx y acceso de solo lectura a GHCR ya configurado, ejecutar:

```bash
node scripts/ci/recovery-registry-manifest.mjs --inspect-registry-read-only receipt.json expected.json
```

Los dos documentos locales deben obtenerse de fuentes independientes y autenticadas. El programa comprueba el formato y concordancia antes de consultar exclusivamente ghcr.io/tadtaxiadvertising/interpretes-rd-{frontend,api,worker}@sha256:... mediante docker buildx imagetools inspect --format '{{.Manifest.Digest}}'. No acepta etiquetas mutables, URLs arbitrarias ni otro repositorio. No hace login, pull de capas, build, push, despliegue ni conexiones al VPS. No imprime salida cruda del cliente ni datos de documentos; límite por archivo 16 KiB, tiempo de consulta 15 s y salida del cliente 16 KiB. La CLI exige modo explícito y rechaza ejecución directa bajo GitHub Actions; CI emplea exclusivamente un cliente simulado. Usar una estación de confianza y credenciales de lectura; la CLI no verifica por sí misma los permisos del cliente o la ubicación del host.

MANIFEST_VISIBLE_REVIEW_ONLY acredita únicamente la respuesta coincidente del cliente para ese manifiesto en el momento de consulta; no comprueba sus capas, plataforma, procedencia, restaurabilidad ni la identidad productiva. UNRESOLVED agrupa ausencia, acceso denegado, timeout y cualquier discrepancia; no significa necesariamente imagen inexistente. No autoriza rollback ni despliegue. El lector local compartido rechaza claves duplicadas antes de usar el documento; otros parsers pueden descartarlas. CI pendiente; no se ha consultado GHCR real con esta herramienta.

## Ensayo aislado de recuperación de una imagen publicada

El workflow manual rehearse-offhost-image-recovery.yml usa un runner GitHub alojado y desechable, permisos contents/actions/packages read y confirmación explícita CONFIRMO_ENSAYO_AISLADO_SIN_DESPLIEGUE. Un operador independiente debe aprobar el SHA histórico y digest exactos mediante OFFHOST_REHEARSAL_APPROVED_SHA y OFFHOST_REHEARSAL_APPROVED_DIGEST. Introducir componente, SHA, digest, ID de ejecución de publicación e intento desde evidencias independientes. El workflow exige la última tentativa exitosa de prepare-offhost-image.yml en main con ese SHA, recupera solo el artefacto nombrado para ese intento y contrasta su contenido. No se modifican variables de aprobación automáticamente. Si existe una tentativa posterior, el ensayo queda bloqueado hasta revisión independiente.

Con el token de paquetes de lectura y el Docker local del runner se verifica la visibilidad del manifiesto, se descarga exclusivamente por digest para linux/amd64 y se compara RepoDigests, plataforma, usuario de servicio, etiquetas OCI de origen/revisión y ausencia de volúmenes declarados. El verificador se ejecuta sobre el ID local inspeccionado, con entrada Node dedicada, UID/GID 1001, sin red, sin montajes solicitados, sin healthcheck, filesystem de solo lectura, capacidades eliminadas, no-new-privileges y límites de recursos. No se inicia el servicio ni se conecta a producción. La imagen y el cliente Docker se consideran de confianza; la ejecución del verificador incluido en la imagen no sustituye una firma, la comprobación independiente de todas las capas o el análisis de código hostil. El control de entorno es una barrera operativa, no una atestación criptográfica del runner. El timeout del cliente no garantiza la cancelación instantánea de operaciones del daemon; se usa un runner desechable, nunca el VPS.

ISOLATED_IMAGE_REVIEW_ONLY significa que la descarga y el verificador de identidad se completaron en el runner, no que la aplicación sea funcional o compatible. El worker verifica su bundle y los componentes web sus árboles compilados definidos. La descarga real depende del acceso a paquetes y de que el manifiesto, artefacto y plataforma sigan disponibles. No se modifica el registro, no se autoriza rollback ni despliegue, no se modifica la congelación. Las pruebas de CI emplean exclusivamente respuestas Docker simuladas; este nuevo workflow manual no se ha ejecutado. No publicar ni restaurar sobre el VPS sin completar el plan de recuperación y verificar contención externa.

## Paridad del verificador de recuperación con publicación

El ensayo manual de recuperación utiliza el USER declarado por la imagen inspeccionada, sin sustituirlo por un UID forzado. Para worker ejecuta el mismo programa Node offline de verify-worker-image-offline.sh: usuario no root, propiedad root y ausencia de escritura por grupo/otros en directorios y archivos críticos, identidad compilada y SHA del bundle. Exige código de salida correcto y salida estándar vacía. Los verificadores web mantienen la comprobación del mensaje exacto y la identidad compilada. El cliente Docker usa SIGKILL para la terminación por timeout; esto no garantiza cancelar tareas ya delegadas al daemon.

Las pruebas comparan el programa worker byte por byte con la prueba de publicación, los usuarios con los tres Dockerfile reales y los nombres/rutas de recibo con los workflows productor y consumidor. Conserva ejecución por ID local inspeccionado, red desactivada, filesystem read-only, sin montajes, sin iniciar aplicaciones, permisos GHCR de lectura y aprobación manual. CI pendiente; no se ha ejecutado el workflow manual ni obtenido una imagen de recuperación real. No acredita compatibilidad entre versiones, procedencia independiente ni autorización de despliegue o rollback. La congelación y la necesidad de comprobar contención externa permanecen vigentes.


## Rechazo de claves JSON duplicadas en evidencia local

El lector local acotado `readEvidence` valida la sintaxis JSON y rechaza nombres de propiedad duplicados en cualquier objeto, incluso con escapes Unicode equivalentes o dentro de arreglos. Se conserva la separación entre documentos independientes, el límite de 16 KiB y el comportamiento de bloqueo antes de consultar Docker. Las pruebas incluyen un indicador de autorización duplicado con valores contradictorios. El cambio se aplica solo a consumidores del lector compartido; no detecta duplicados en documentos ya parseados por otros canales, no verifica autenticidad ni autoriza publicación, despliegue o rollback. CI del cambio pendiente; no se consulta GHCR ni producción.
