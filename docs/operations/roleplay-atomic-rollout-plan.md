# Despliegue controlado de Audio Studio — STAGED, no autorizado para producción

## Estado y requisitos previos

El código y el SQL preparado no equivalen a instalación ni a despliegue. Mantener todas las banderas de subida directa y nueva asignación desactivadas. La prueba local del proveedor aceptó dos escrituras concurrentes; la protección de escritura de nuestra aplicación pasó su piloto local, pero la infraestructura hospedada todavía no está certificada.

Antes de considerar una instalación: validar CI, respaldo restaurable, destino y versión del servicio, ausencia de firmantes antiguos, control exclusivo de los prefijos privados, permisos efectivos y capacidad real de toda la organización. El informe `npx tsx scripts/inspect-roleplay-storage-budget.ts --check-only` es diagnóstico de solo lectura. Si el esquema es parcial, detenerse: no ejecutar CREATE IF NOT EXISTS ni reparar el historial automáticamente.

## Orden único de instalación

Los seis archivos originales permanecen fuera de prisma/migrations. El manifiesto fijo `scripts/roleplay-staged-install-plan.ts` registra orden y SHA-256 de cada fuente, elimina únicamente las envolturas BEGIN/COMMIT conocidas para la prueba conjunta y rechaza cambios inesperados en ellas. No es un parser general de SQL ni un ejecutor de producción.

| Orden | SQL en docs/operations/staged-sql | Dependencia |
| --- | --- | --- |
| 1 | roleplay-bilingual-openings.sql | Sesiones, escenarios y respuestas existentes |
| 2 | roleplay-upload-reservations.sql | Esquema público |
| 3 | roleplay-final-write-claims.sql | Reservas |
| 4 | roleplay-final-upload-evidence.sql | Reservas |
| 5 | roleplay-direct-upload-budget.sql | Reservas |
| 6 | roleplay-unused-upload-capacity.sql | Reservas, barrera, evidencia y presupuesto |

CI ensaya la instalación completa en una única transacción de una base temporal aleatoria del PostgreSQL aislado. Valida el catálogo conjunto, presupuesto cero, recuperación desactivada, compatibilidad de sesión histórica y guard de apertura. Revierte el ensayo aun cuando sea exitoso. Luego introduce una colisión en el quinto archivo y comprueba que toda la transacción se revierta, incluidos los cuatro primeros archivos. Las pruebas individuales continúan ejecutándose después. No se crea un instalador que acepte una conexión de producción.

## Separación de fases

1. **Esquema**: previa autorización específica, respaldo restaurable y ventana de mantenimiento, instalar únicamente SQL revisado y con flags desactivados. Comprobar esquema y permisos efectivos.
2. **Storage**: comprobar metadatos de ambos buckets privados, crear únicamente el bucket de apertura faltante mediante API autorizada, no cambiar el bucket histórico. Probar capacidad y aislamiento con fixtures sintéticos. Estas operaciones no son parte de la transacción PostgreSQL.
3. **Runtime**: verificar versión efectivamente desplegada en todas las réplicas, configuración HTTPS y acceso seguro. No habilitar firmas si existen procesos antiguos. Vinculación de metadatos de asignación, límites de solicitudes y pruebas de publicación completa siguen siendo requisitos.
4. **Piloto**: solo tras resolver los bloqueos, autorizar una capacidad pequeña dentro del margen real de cuota y comprobar una asignación individual sintética, reproducción, apertura, respuestas y revisión. La devolución de capacidad permanece desactivada hasta su aprobación específica.
5. **Ampliación**: revisar resultados y presupuesto antes de aumentar el alcance.

## Reversión

Antes del COMMIT de la instalación, cualquier fallo debe producir ROLLBACK total. Después del COMMIT, no eliminar tablas, columnas, registros, archivos, cargos o barreras de escritura como reacción automática. Primero detener nuevas reservas y asignaciones; conservar los servicios de lectura y apertura de sesiones que ya requieren el protocolo. Detener nuevas escrituras si su seguridad está en duda y reconciliar operaciones pendientes. Revisar el plan de recuperación con respaldo restaurable y estado real de sesiones; una restauración puede perder actividad posterior al respaldo. Nunca desactivar indiscriminadamente una protección necesaria para sesiones ya publicadas. No reciclar claves ni devolver cargos por falta de respuesta.

Este documento y las pruebas de CI no autorizan ejecución en el proyecto hospedado. La reversión probada es únicamente la de DDL sin confirmar en la base desechable, no la restauración de producción ni la reversión de Storage.

## Vinculación de asignación antes de firmar (staged)

La reserva requiere la asignación completa validada, con el mismo número de escenarios que archivos. El servidor calcula SHA-256 versionado del intérprete y todos los campos ordenados de escenarios, normalizando campos opcionales nulos. El cargo pasa de UNISSUED a SIGNING_STARTED y guarda assignment_hash en una sola operación antes de pedir la primera firma. El CHECK y trigger impiden cambiar la huella después. La publicación y recuperación exigen la coincidencia del cargo con propietario, clave, reserva y asignación; la transacción de publicación vuelve a comprobarla. No se admite vincular datos por primera vez al publicar ni recuperar automáticamente cargos sin huella. El SQL sigue staged y se ha actualizado en el sexto archivo del manifiesto; no instalar sobre una versión parcial previa. La huella no acredita calidad clínica, consentimiento ni correspondencia semántica con el audio; no se almacena una copia adicional del texto. El formulario antiguo de multipart no cambia. Las solicitudes de reserva directas sin asignación se rechazan; el cliente actualizado envía el mismo borrador validado al reservar y publicar. El límite JSON sube a 1 MiB para los metadatos, aún falta limitar el tiempo de lectura. Pruebas CI pendientes.

## Evidencia de preinstalación — 2026-11-29 (solo lectura; NO-GO)

El operador aportó un diagnóstico de 2026-11-29T10:16:00.284Z con SHA de frontend `0f94d9e71956b062354df241ae1748527510f810`. La revisión de GitHub se fijó en `85157c6d179b00cb7a6be57efbf749751357418d`; entre ambas revisiones solo cambian la página de preview y el helper/test de enlaces de biblioteca, no los seis SQL staged. El SHA del operador no atestigua todas las réplicas, el backend o el worker.

- [CI del SHA informado](https://github.com/tadtaxiadvertising/interpretes-rd/actions/runs/46210634790): aprobado; el log confirma ensayo atómico de los seis SQL, catálogo completo, compatibilidad legacy, guard de apertura, capacidad cero y rollback ante colisión tardía. Pruebas unitarias/E2E y control estático de ese SHA también aprobados. La revisión posterior aún tenía validaciones en curso al consultarla. El ensayo utiliza un PostgreSQL desechable con esquema mínimo: no acredita restauración ni instalación hospedada.
- En el proyecto Supabase conectado, las siete columnas del fixture (id/status/current_scenario_index de sesiones, id/session_id de escenarios, id/scenario_id de respuestas) coinciden en tipo y nulabilidad. Las nueve tablas nuevas, los once triggers y `requires_bilingual_opening` estaban ausentes en la comprobación previa. Esta coincidencia no equivale a un diff íntegro ni verifica locks, roles o triggers existentes.
- Sesiones: 1 DRAFT, 7 INVITED, 3 STARTED, 3 CANCELLED. Preservar especialmente las 11 no terminales; no cambiar sus estados ni exigir aperturas retroactivamente.
- El ledger `roleplay_creation_requests` existe, tiene RLS, sin grants efectivos de tabla/columna para anon/authenticated ni políticas, y las siete restricciones están validadas, incluida la restricción reforzada de resultado (máximo 1000 sesiones) y longitud del actor. No hay filas. Sin embargo, no aparece la entrada `20261121210000_roleplay_creation_idempotency_ledger` en `public._prisma_migrations`. No inferir el mecanismo de instalación. Revisar procedencia e historial completo con el responsable de la base antes de ejecutar cualquier migración general; ni volver a aplicar el hardening staged ni marcar la migración como aplicada automáticamente.
- Inventario anterior de Storage: 102 objetos del bucket histórico público, 21 766 817 bytes según metadatos, sin tamaños desconocidos; bucket privado de audio presente y vacío, bucket privado de apertura ausente. Cero políticas registradas en storage.objects no demuestra seguridad efectiva ni acceso real de la cuenta de servicio. No modificar el bucket histórico. La cuota facturada y capacidad disponible de la organización no están verificadas.

### Identidad de las fuentes revisadas

Estos identificadores son SHA de blobs Git (no SHA-256 de contenido). El manifiesto existente calcula SHA-256 de los archivos al ensayar. Comparar ambos contra la revisión exacta aprobada antes de autorizar una instalación.

| Orden | Archivo | Blob Git |
| --- | --- | --- |
| 1 | roleplay-bilingual-openings.sql | ed16108a72be63c3c17008b76bc85c5df444623c |
| 2 | roleplay-upload-reservations.sql | 60136a688bed4a463dfe90874353c6faec382ec7 |
| 3 | roleplay-final-write-claims.sql | e3552dd9b17dadfc46a45442b021c60b64d3f6cc |
| 4 | roleplay-final-upload-evidence.sql | ad904efa0e318192e762d5440afe0a126f72c50f |
| 5 | roleplay-direct-upload-budget.sql | afb65c076c9ea99f8cc4ce6a74405866ef4e3b5d |
| 6 | roleplay-unused-upload-capacity.sql | bd2d2c61352ca1eb5181bedd0f9433cfb7d1c9db |

### Puertas pendientes (no autorizadas por esta evidencia)

1. Identificar proyecto, conexión directa con TLS, roles efectivos de runtime e historial de instalación. Repetir inventario y diagnóstico antes de la ventana; cualquier esquema parcial o cambio de fuente requiere revisión.
2. Acreditar respaldo restaurable de base y un plan de conservación/restauración de objetos de Storage por separado. Verificar espacio real y cuota de toda la organización. No inferir cuota libre del inventario ni liberar cargos.
3. Obtener CI verde de revisión exacta, control de Auto Deploy y autorización específica de mantenimiento e instalación, con tráfico/escrituras coordinados y plan de recuperación. Sigue vigente `easypanel-incident-freeze.md`.
4. Ensayar en un entorno no productivo representativo con roles y restricciones efectivos. Solo después de aprobación de los pasos anteriores, el responsable podrá valorar una instalación atómica de los seis archivos con capacidad cero, devolución desactivada y todas las banderas apagadas; no es una instrucción de ejecución.
5. Repetir diagnóstico tras instalación aprobada; preparar el bucket de apertura mediante API autorizada, comprobar permisos/aislamiento y fixtures sintéticos. Validar SHA en todas las réplicas y cliente compilado. Una aprobación separada es necesaria para asignar capacidad y activar el piloto.

**Resultado: NO-GO para instalar o activar en producción.** Este registro no modifica esquema, Storage, historial de migraciones, configuración, cuotas ni servicios. No sustituye la autorización de cambio.

