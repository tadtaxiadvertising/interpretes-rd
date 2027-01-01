# Idempotencia de importaciones CSV de producción — propuesta NO ACTIVADA

Estado: REVIEW_ONLY / NO_GO. No contiene una migración ejecutable ni cambia el modelo Prisma.

## Problema y decisión

La ruta legacy `POST /api/import/csv` crea un ProductionLog por fila válida y admite resultados parciales. Una respuesta perdida, un reinicio del navegador o dos solicitudes simultáneas pueden producir registros adicionales. El bloqueo de doble clic no garantiza idempotencia durable.

No imponer una unicidad global por intérprete, fecha, cuenta, minutos, llamadas o adherencia: varias jornadas parciales o registros legítimos pueden coincidir. Tampoco deduplicar automáticamente por el hash de todo el archivo: dos importaciones intencionales distintas pueden contener bytes idénticos. No borrar, combinar ni cambiar registros históricos.

## Contrato propuesto (pendiente de revisión)

1. El cliente genera un UUIDv4 criptográficamente aleatorio para cada **intento** de importación; conserva la misma clave ante respuesta ambigua, incluyendo recarga de página. Un nuevo intento intencional exige confirmación expresa. No almacenar el CSV ni PII en almacenamiento del navegador.
2. El servidor verifica autorización administrativa antes de consultar recibos o leer el cuerpo. Vincula el intento a la identidad canónica autenticada, tipo de importación y SHA-256 de los bytes originales, con versión del contrato. No aceptar un actor declarado por el cliente. El digest no es prueba de autorización. No registrar contenidos, tokens ni identificadores personales.
3. Una reserva única durable del intento debe distinguir NEW, REPLAY, CONFLICT e IN_PROGRESS. Una clave ya utilizada con otro actor, tipo o digest no permite escrituras ni revela un recibo ajeno.
4. Cada fila usa el número lógico de registro del archivo original dentro de ese intento. Una clave única (intento, índice) impide dos escrituras para la misma fila. Insertar ProductionLog y recibo de fila en **la misma transacción**; no registrar éxito antes del commit. La referencia al ProductionLog debe proteger su integridad y no causar borrado en cascada. Diseñar las restricciones y permisos con DBA.
5. Conservar el resultado terminal seguro de cada fila, incluidas las fallidas por validación; una corrección de archivo es otro intento confirmado, no una reutilización de clave con bytes distintos. Un resultado de transacción ambiguo se reconcilia mediante recibo durable, nunca mediante un segundo create sin comprobar. Resolver el contrato de reanudación para errores transitorios antes de implementarlo.
6. Un replay reconstruye los mismos conteos y números de fila sin repetir escrituras, incluyendo importaciones parcialmente completadas. No recalcular registros confirmados usando las tarifas o referencias actuales.
7. Definir retención sin permitir que borrar recibos habilite replays silenciosos. Mantener los recibos privados, RLS y permisos de servidor revisados. No incluir importaciones legacy anteriores como intentos artificiales.

## Gates antes de activar

- Aprobación del contrato de intentos nuevos/reintentos, retención y semántica de errores parciales.
- Diseño de DDL separado bajo staged-sql, no en prisma/migrations, con verificación de catálogo y compatibilidad de cliente Prisma. Sin backfill ni aplicación automática.
- Pruebas PostgreSQL descartables: dos solicitudes concurrentes con la misma clave, clave ajena, bytes distintos, filas idénticas en intentos diferentes, crash antes/después de commit, respuesta perdida, fallo de una fila, reanudación tras reinicio y conflictos de borrado.
- Pruebas de autorización y privacidad de recibos y E2E de navegador tras recarga, respuesta perdida y confirmación explícita de nuevo intento.
- Verificación de esquema y proceso de rollout/rollback autorizados por separado. Si el esquema no está certificado, no habilitar el escritor.
- No dar por resuelto el riesgo hasta tener evidencia de integración y concurrencia real; los límites de archivo y filas no son idempotencia.

La intervención actual solo limita el tamaño del CSV (2 MiB), cuerpo multipart (2 MiB + 64 KiB), inactividad de lectura (15 s) y registros lógicos (500), antes de operaciones de negocio. Estos presupuestos son conservadores y se alinean con los bloques de producción existentes; deben revisarse según casos de uso y capacidad del servidor. La importación sigue admitiendo resultados parciales por fila y no se ha cambiado su política de nómina.
