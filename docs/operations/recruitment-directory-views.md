# Directorio de reclutamiento: vistas y conservación de expedientes

## Alcance

Se revisó main 02ec3c2 y el PR #1549, aún abierto al iniciar esta mejora. El modelo declara estados terminales HIRED, REJECTED, WITHDRAWN y EXPIRED. No existe un estado de archivado administrativo independiente; WITHDRAWN y REJECTED tienen significados de negocio distintos. No se introduce un estado nuevo ni se modifica una candidatura para ocultarla.

El directorio ofrece Todos (predeterminado), En proceso (aplicación no terminal), Cerradas (aplicación terminal) y Sin postulación (sin aplicación). Los filtros se ejecutan en Prisma antes del límite de 50 expedientes y se conserva el orden descendente de creación con desempate por ID. La restricción de aplicación única por candidato del esquema permite separar las vistas; la vista Todos conserva la disponibilidad de expedientes legacy. Los estados y sus etiquetas no cambian. Se conserva la autorización administrativa del layout y los controles de las acciones existentes.

La búsqueda local por nombre, contacto, país o etiqueta de estado se aplica a los registros cargados, ignora mayúsculas y acentos y no añade PII a URLs. No es una búsqueda global. La exportación conserva el conjunto cargado de la vista, no el subconjunto de búsqueda local. Los indicadores se etiquetan como datos de la vista, no totales globales ni mensuales. Se distingue fallo de consulta de un resultado vacío; no se exponen errores de conexión. Los enlaces de vista solo contienen valores de una lista permitida.

## Validación y límites

Pruebas de filtros Prisma, parámetros inválidos, estados terminales, búsqueda normalizada, interacción de búsqueda/limpieza, estado vacío y fallo de consulta. Pendiente CI y comprobación visual en navegador.

Este cambio de presentación no archiva activamente un candidato, no revoca accesos, no altera el estado de aplicación ni impide asignaciones. El archivado real requiere una decisión de retención y un contrato separado (motivo, autor autenticado, fecha, restauración explícita, auditoría y comprobación de dependencias), así como coordinación con los escritores de asignación, invitación, contratación y notificaciones. No usar WITHDRAWN como sustituto automático de un archivado; por ejemplo, HIRING solo permite HIRED y OFFER_SENT no admite WITHDRAWN en la máquina de estados actual. No se cambia la política de eliminación del PR #1549. Rama independiente basada en main, sin migraciones ni despliegue.


## Corrección de CI

El head 6c70636 de #1550 falló los tres workflows. El build Next.js rechazó el parámetro opcional/default de la página (unión con undefined incompatible con PageProps); se usa ahora searchParams Promise requerido y se adaptan las invocaciones de prueba. Los tests específicos de directorio y búsqueda sí pasaron, pero workspace-light-theme.test.ts buscaba el region accesible en el archivo anterior de la página; se actualiza la ruta del mismo guard al componente que contiene la tabla, sin eliminar la exigencia de nombre accesible, tabIndex y scroll. Nuevo head pendiente CI. #1549 ya integrado con 4/4 checks; no se modifica su política ni se introducen escrituras de archivado.


## Paginación y sincronización con main

Los workflows Static Quality y Unit and Browser E2E de 5de97ce aprobaron; el pipeline aún estaba en ejecución en la comprobación inicial. Se sincronizó la rama con main 4b4fdb1 mediante commit de merge ccf68b9, comprobando los árboles completos: los 8 archivos de main y los 9 archivos del directorio no se solapan y conservaron sus blobs exactos. Se actualizó exclusivamente la rama de trabajo, sin force push.

Cada vista consulta 51 filas con orden existente (createdAt descendente, id descendente), offset validado y filtro antes del límite. Se presentan/exportan únicamente 50; la fila adicional solo determina si existe una página siguiente. Enlaces Primera/Anterior/Siguiente preservan la vista; cambiar de vista vuelve a página 1. La búsqueda se reinicia entre páginas y opera localmente sin PII en URL. Los indicadores y CSV corresponden a la página cargada, no al conjunto total ni al filtro local. Se limita el parámetro a páginas 1..1000 (50.000 filas por vista) para acotar el coste del offset; los parámetros inválidos se interpretan como página 1. El límite se comunica si aún existen filas. No es paginación por snapshot: altas, bajas o cambios de estado concurrentes pueden mover resultados entre páginas. Para directorios mayores o búsqueda global se requiere un mecanismo indexado y paginación por cursor.

Pruebas de parámetros inválidos, preservación de vista, offset, ausencia de la fila adicional en el render y recuperación desde página vacía. Nuevo head pendiente CI y verificación visual. No cambia el archivado, la autorización ni los datos productivos.


## Búsqueda global privada y acceso directo

#1550 integrado con 3/3 workflows aprobados en 80ef20a. Se incorpora un buscador explícito en todo el directorio, independiente de los filtros de página. La acción de servidor valida admin en cada llamada y exige coincidencia del perfil vinculado con rol admin persistido. No acepta identidad, filtros arbitrarios ni offsets de cliente. La entrada exige 3..150 caracteres útiles, hasta cinco términos de al menos dos caracteres y página entera 1..100. Cada término debe coincidir con alguno de nombre, correo, teléfono o provincia, con contains insensitive y escape literal de metacaracteres LIKE. La consulta usa select mínimo de identificación/contacto/estado, orden estable, 21 filas con máximo 20 devueltas y statement_timeout local de 3000ms en transacción de 5000ms. No se devuelve nota, documento, evaluación ni fila de anticipación.

El formulario envía los términos mediante Server Action, no por URL; los enlaces de resultado solo contienen el identificador numérico interno del candidato. No se registra explícitamente la consulta ni errores crudos; esto no garantiza que instrumentación externa, logs de infraestructura o ORM nunca capturen datos. El acceso directo ?candidate=ID vuelve a comprobar actor y perfil administrativo, limita la lectura a ese ID y permite usar las acciones existentes; un ID inválido no se convierte en consulta amplia. La navegación no implica modificación de expediente. El buscador local anterior sigue disponible.

Pruebas de contrato, autorización, proyección, timeout configurado, lookahead, privacidad de error, acceso directo e interacción. Pendiente CI, prueba real de PostgreSQL del escape de patrones y de los límites de consulta, y revisión visual. La búsqueda global es insensible a mayúsculas pero no garantiza equivalencia de acentos (la local sí los normaliza). No hay índice nuevo ni rate limit distribuido; se requiere medición de rendimiento y observabilidad privada antes de incrementar límites. Los perfiles administrativos cuyo rol aún no esté sincronizado pueden necesitar abrir el layout existente antes de utilizar esta acción. Paginación por offset no es un snapshot. No se introduce archivado activo, escritura, migración ni despliegue.


### Piloto real de búsqueda PostgreSQL

El head 5f51a79 pasó Static Quality; los otros dos workflows seguían en ejecución en la comprobación inicial. Se amplía #1551 con un workflow independiente Isolated recruitment search PostgreSQL (PostgreSQL 16, Node 22, dependencias fijadas), activado por cambios del contrato, acción, piloto, esquema Prisma o lockfile. El piloto solo se habilita con CI=true, GITHUB_ACTIONS=true, RECRUITMENT_ISOLATED_SEARCH_PILOT=true y entorno no productivo. Usa host loopback y base recruitment_search_test fijos, comprueba identidad antes de DDL y crea exclusivamente un esquema mínimo y datos sintéticos. La autenticación se simula; la acción, lectura de perfil, transacción y consulta Prisma se ejecutan realmente.

Se comprueba coincidencia literal de %, _, barra inversa y apóstrofe frente a señuelos, términos combinados, mayúsculas, ausencia de coincidencias falsas y texto parecido a SQL. Se comprueban 45 coincidencias con fecha empatada en páginas 20/20/5, orden por ID, exclusión del lookahead, proyección sin notas, relación de estado, perfil demotado o inexistente, timeout efectivo de 3s y restauración de la configuración de conexión tras commit. Una segunda conexión mantiene un lock exclusivo real: la acción debe retornar unavailable mientras la tabla sigue bloqueada y recuperar el resultado tras liberación. No se modifica la acción productiva, se añaden únicamente pruebas y CI.

Pendiente ejecución del nuevo workflow y CI completo. El fixture mínimo no sustituye una prueba de esquema íntegro, autenticación real, carga a escala, collation de producción, índices, pooler remoto ni revisión de logs de infraestructura. No se declara una latencia garantizada ni se habilita archivado/migración/despliegue.
