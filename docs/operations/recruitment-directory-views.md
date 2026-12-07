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
