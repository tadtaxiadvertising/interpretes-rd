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
