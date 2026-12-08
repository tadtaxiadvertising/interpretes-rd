# HappyScribe: cambio coordinado de clave y token mediante controles existentes

**Procedimiento de recuperación propuesto; no ejecutar durante la congelación sin aprobación operativa específica.** No introduce rutas, comandos de producción, funciones SQL, migraciones ni despliegues. No sustituye la contención del incidente ni la rotación de las demás credenciales. El comportamiento de los controles descritos se revisó en el código del commit `b69855b48397b0a315bfe802bdde68c1371603a3`; comprobar primero que corresponda al proceso real antes de aplicar este procedimiento. El SHA registrado por un panel no es prueba del proceso efectivo.

## Elegir una ruta

La ruta A utiliza únicamente las funciones administrativas existentes y requiere una interrupción planificada de HappyScribe. Es una **retirada deliberada de la credencial antigua**, no una reescritura atómica del ciphertext. Requiere respaldo protegido, revocación del proveedor, autorización de retiro y capacidad de cambiar exclusivamente configuración runtime. No usarla si se exige preservar la fila original o si no se puede impedir su uso concurrente. La ruta B (reemplazo atómico, clave original ausente, ciphertext no recuperable u otros impedimentos) requiere una intervención distinta y revisada; los ensayos staged no son herramientas de producción.

## Ruta A: secuencia coordinada

| Fase | Operación autorizada | Evidencia de salida y condición de parada |
| --- | --- | --- |
| 0. Contención | Verificar acceso administrativo seguro, detener disparadores externos de build/deploy, proteger registros y backups, obtener aprobación de mantenimiento, identificar instancias y consumidores. Revisar también otros secretos expuestos. | Sin contención, respaldo verificable y acceso seguro: detener. No autorizar la compilación externa como sustituto de estas comprobaciones. |
| 1. Ventana | Designar un operador y excluir otras escrituras administrativas. En Roleplays → Configuración Audio Studio, desactivar la integración HappyScribe y guardar sin escribir ni retirar el token. | Recargar el panel; integración desactivada y MP3 desactivado. La desactivación debe estar persistida, no solo en el borrador UI. Comprobar que nuevas solicitudes de proveedor quedan bloqueadas; esperar o detener de forma controlada las ya iniciadas. No asumir que guardar cancela solicitudes en curso. |
| 2. Comprobar la credencial | Revisar solamente metadatos del panel: tokenSource=panel, encryptionReady=true, credentialUsable=true, organización válida. Verificar respaldo seguro del registro y la configuración, sin copiar secretos a registros de incidencia. | Si la clave original no está disponible en el runtime o no descifra el registro, detener. No instalar una clave expuesta para eludir el bloqueo. |
| 3. Proveedor | Crear un token nuevo en el panel autorizado del proveedor y verificar de forma privada que corresponde a la organización y permisos mínimos necesarios, sin descargar transcripciones. Revocar el token antiguo y cualquier fallback comprometido según la estrategia de contención; comprobar revocación. | No utilizar el token antiguo para servicio normal ni reactivar fallback. Si la verificación o revocación no puede confirmarse, mantener desactivado y detener. |
| 4. Retiro deliberado | Con integración persistida como desactivada y respaldo/retirada aprobados, utilizar la opción de retirar el token de panel existente y guardar sin proporcionar reemplazo en el mismo formulario. La revisión del formulario y la protección de descifrado deben mantenerse intactas. | Recargar y confirmar ausencia del registro de panel por metadatos o consulta booleana; verificar integración aún desactivada. Si el guardado tiene conflicto, error o resultado incierto, releer el estado antes de cualquier reintento. Nunca borrar manualmente la fila para evadir una protección. |
| 5. Cambio de runtime | En la ventana aprobada, generar una clave nueva en el gestor de secretos, actualizar `AUDIO_STUDIO_ENCRYPTION_KEY` únicamente en el servicio Next.js `interpreters`, retirar el fallback `HAPPY_SCRIBE_API_TOKEN` si no es necesario y mantener `HAPPY_SCRIBE_MEDIA_PROXY_ENABLED=false`. Preservar toda configuración no relacionada. | Aplicar cambios solo por un mecanismo revisado de runtime, sin enviar secretos como build args ni reconstruir en el VPS. Si el panel exige recompilar, imprime secretos o no permite verificar una configuración runtime segura, detener. Confirmar que todas las instancias antiguas quedaron fuera de servicio antes de guardar un nuevo ciphertext. |
| 6. Guardar reemplazo | Con la integración aún desactivada, guardar solo el token nuevo mediante el campo privado de Configuración Audio Studio. Mantener organización y preferencias originales; no habilitar MP3. | Recargar: tokenSource=panel, encryptionReady=true, credentialUsable=true, environmentFallbackAvailable=false (si se retiró el fallback), integración desactivada y MP3 desactivado. Verificar por instancia o con evidencia de convergencia de todas las réplicas. Ante fallo, no reactivar. |
| 7. Reactivación limitada | Solo con aprobación separada, habilitar HappyScribe sin habilitar MP3. Usar Probar conexión en el panel, con el token ya guardado. Verificar la biblioteca de SRT y controles administrativos sin importar material privado como prueba. | Comprobar resultado de conexión, credencial y versión runtime; confirmar que usuarios sin rol admin no acceden. Si falla, desactivar inmediatamente por el control existente y diagnosticar sin secretos. |
| 8. Cierre | Registrar fechas, actores autorizados, SHA real, estado de revocación, comprobaciones y referencias al respaldo protegido. | No registrar claves, tokens, ciphertext, cabeceras, URLs secretas ni respuestas del proveedor. La rotación de otros secretos y el levantamiento de la congelación requieren evaluación independiente. |

## Dependencias que no deben confundirse

- El código consulta primero la desactivación persistida, antes del token de panel o de entorno. Quitar el token de panel con la integración habilitada puede activar el fallback de entorno. Por eso se separan las fases 1 y 4 y se comprueba el estado entre ellas.
- El panel no permite la prueba de conexión cuando la integración está desactivada, hay cambios sin guardar o la credencial no es utilizable. La verificación privada del candidato en fase 3 no puede sustituirse por ese botón mientras está desactivada. Los helpers staged de verificación de candidato y preparación vinculada no están conectados a la aplicación.
- Una credencial de panel presente e indescifrable bloquea tanto eliminación como reemplazo. El cambio de clave antes de retirar el registro impediría utilizar la ruta A.
- El runtime actual utiliza una sola clave de cifrado. Una transición con instancias antiguas y nuevas simultáneas puede romper el descifrado o permitir escrituras con la clave antigua. El conteo de réplicas deseadas/activas no prueba que todas tengan la nueva clave.
- `ENCRYPTION_KEY` y `AUDIO_STUDIO_ENCRYPTION_KEY` son independientes; este procedimiento no rota la primera ni la clave de acciones de servidor.

## Ruta B y recuperación de fallos

Si falta la clave original, la credencial no es utilizable, no se autoriza retirar la fila, existe una obligación de preservar el registro en su lugar o no se puede asegurar el cambio coordinado del runtime, detener la ruta A. Mantener la integración desactivada y diseñar una sustitución controlada con respaldo, autorización y auditoría; no bypass de la validación ni SQL improvisado. Los módulos y pruebas staged documentados en `happyscribe-staged-rotation.md`, `happyscribe-candidate-probe.md`, `happyscribe-bound-rotation.md` y `happyscribe-rotation-cas-rehearsal.md` son evidencia preparatoria, no permiso para ejecutar en producción.

Ante incertidumbre en cualquier guardado, inspeccionar el estado antes de repetir; ante fallo de runtime, conservar el modo desactivado y restaurar disponibilidad con una revisión aprobada sin reutilizar secretos comprometidos. No volver a activar un token revocado, ni restaurar una copia de base de datos global para recuperar una configuración individual. Si no puede recuperarse una condición segura, escalar al responsable autorizado y mantener el servicio de HappyScribe fuera de uso.

## Evidencia de ejecución (rellenar solo en registro privado sin secretos)

- Referencia de incidente y aprobación de ventana.
- Evidencia de contención de disparadores y respaldo verificable.
- Integración desactivada y solicitudes previas drenadas.
- Token anterior revocado, token nuevo verificado (sí/no; sin valores).
- Registro antiguo retirado con aprobación (sí/no).
- Configuración runtime convergente y fallback retirado (sí/no).
- Credencial de panel utilizable, conexión administrativa y control de acceso (sí/no).
- SHA efectivo, fecha, responsable y resultado. Mantener MP3 desactivado.

Fuentes de código: `src/lib/roleplay/happyscribe-settings.ts`, `src/app/actions/audio-studio-settings.ts`, `src/app/admin/roleplays/settings/settings-form.tsx`, `src/app/api/admin/happyscribe/transcriptions/route.ts`, `easypanel/README.md` y `happyscribe-encryption-key-recovery.md`. Este procedimiento es complementario a la recuperación de una clave perdida, no la modifica ni autoriza reinstalar una clave comprometida.
