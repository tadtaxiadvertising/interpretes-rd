# Preflight administrativo: presencia y documentos (solo lectura)

No es una autorización de despliegue ni un migrador. No ejecutar cambios de permisos, provisión, retención o captura desde este diagnóstico. El SQL de presencia staged sigue terminando en ROLLBACK.

## Evidencia necesaria
- Ejecutar `scripts/ci/observed-online-readiness.sql` con la identidad efectiva de conexión del backend, en entorno aprobado. No usar una cuenta elevada como sustituto de esa identidad. Devuelve booleanos de catálogo, no registros de intérpretes. No imprime roles ni definiciones SQL.
- `scripts/ci/recruitment-document-storage-readiness.sql` requiere el esquema Storage de Supabase y una identidad de diagnóstico autorizada a leer la metadata de buckets. Devuelve únicamente indicadores de privacidad, tamaño, formatos, RLS y cantidad de políticas; si falta acceso/esquema, el diagnóstico queda bloqueado. No lee storage.objects ni rutas, documentos o datos personales.
- Los checks no certifican la lógica de la función ni la totalidad de constraints, triggers, ACL o políticas. Contrastar el esquema completo con el SQL revisado. No confundir conteo de políticas con prueba de aislamiento: verificar acceso real de roles y dos identidades sintéticas distintas en entorno aislado, incluidas lectura, carga, reemplazo y firma. Nunca usar documentos reales.

## Bloqueos de activación
La función de presencia SECURITY INVOKER necesita DML y ejecución efectivos. El diseño staged carece de políticas de runtime; una cuenta normal sujeta a RLS no podrá escribir. Una cuenta propietaria o con BYPASSRLS no es evidencia de mínimo privilegio. Resolver este contrato con un rol/política explícitamente aprobados antes de habilitar la variable OBSERVED_ONLINE_TIME_ENABLED; no ampliar permisos como atajo. No existe un resultado global READY en este diagnóstico.

Para documentos: verificar bucket privado, límite de 10 MiB y allowlist exacta de los cinco MIME soportados. Aun con estos checks verdes se requiere una auditoría de políticas y pruebas cruzadas, análisis antimalware en un entorno privado, revisión de concurrencia y retención. Para archivos huérfanos: primero inventario sin borrado; reconciliar DB y Storage, respetar cargas en curso y commits ambiguos. Cualquier eliminación requiere un flujo separado autorizado.

Para presencia: aprobación de retención (12 meses es propuesta), cobertura desde fecha de activación sin backfill, ensayo de carga y latencia, rollback probado, y verificación de disponibilidad real. Mantener captura desactivada mientras cualquiera de estos puntos siga pendiente.

CI usa únicamente PostgreSQL desechable con roles y metadatos ficticios. Comprueba que el diagnóstico falla ante tablas ausentes, ACL de columna y ejecución pública, y bucket público o formatos incorrectos. No equivale a auditoría productiva.

## Ensayo de mínimo privilegio (alternativa, no migración)

El verificador CI incorpora `scripts/ci/verify-observed-online-roles.sql`: roles ficticios NOLOGIN sin BYPASSRLS, separados del propietario de tablas. La función existente se ensaya como SECURITY DEFINER con propietario limitado a las dos tablas y políticas explícitas; conserva nombres calificados y search_path fijo. El rol runtime solo puede ejecutar el acumulador y leer las tres columnas requeridas por el directorio; no puede leer el cursor ni modificar o eliminar agregados directamente. No es miembro del propietario de la función. Los roles externos permanecen sin acceso. El ensayo comprueba operaciones reales y termina en ROLLBACK, incluido el cambio de propietario, roles, ACL y datos sintéticos.

Esta alternativa **no** está instalada en el esquema staged ni en producción. El diagnóstico de solo lectura anterior caracteriza el contrato INVOKER sin políticas y no certifica esta alternativa; deberá adaptarse si se aprueba el nuevo contrato. No usar el SQL de fixture como migración. La base de datos real requiere revisión de dependencias, propietarios, membresías transitivas, políticas, exposición de RPC, credenciales de conexión y capacidad del proveedor. El runtime de aplicación actual usa la conexión Prisma compartida: hay que verificar que no herede privilegios incompatibles o diseñar una conexión restringida separada. El acumulador sigue confiando en el ID y timestamp autenticados por el servidor, no valida identidad web por sí mismo. No habilitar la captura ni utilizar la métrica para pagos.
