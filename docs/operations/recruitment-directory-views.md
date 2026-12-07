# Directorio de reclutamiento: vistas y conservación de expedientes

## Alcance

Se revisó main 02ec3c2 y el PR #1549, aún abierto al iniciar esta mejora. El modelo declara estados terminales HIRED, REJECTED, WITHDRAWN y EXPIRED. No existe un estado de archivado administrativo independiente; WITHDRAWN y REJECTED tienen significados de negocio distintos. No se introduce un estado nuevo ni se modifica una candidatura para ocultarla.

El directorio ofrece Todos (predeterminado), En proceso (aplicación no terminal), Cerradas (aplicación terminal) y Sin postulación (sin aplicación). Los filtros se ejecutan en Prisma antes del límite de 50 expedientes y se conserva el orden descendente de creación con desempate por ID. La restricción de aplicación única por candidato del esquema permite separar las vistas; la vista Todos conserva la disponibilidad de expedientes legacy. Los estados y sus etiquetas no cambian. Se conserva la autorización administrativa del layout y los controles de las acciones existentes.

La búsqueda local por nombre, contacto, país o etiqueta de estado se aplica a los registros cargados, ignora mayúsculas y acentos y no añade PII a URLs. No es una búsqueda global. La exportación conserva el conjunto cargado de la vista, no el subconjunto de búsqueda local. Los indicadores se etiquetan como datos de la vista, no totales globales ni mensuales. Se distingue fallo de consulta de un resultado vacío; no se exponen errores de conexión. Los enlaces de vista solo contienen valores de una lista permitida.

## Validación y límites

Pruebas de filtros Prisma, parámetros inválidos, estados terminales, búsqueda normalizada, interacción de búsqueda/limpieza, estado vacío y fallo de consulta. Pendiente CI y comprobación visual en navegador.

Este cambio de presentación no archiva activamente un candidato, no revoca accesos, no altera el estado de aplicación ni impide asignaciones. El archivado real requiere una decisión de retención y un contrato separado (motivo, autor autenticado, fecha, restauración explícita, auditoría y comprobación de dependencias), así como coordinación con los escritores de asignación, invitación, contratación y notificaciones. No usar WITHDRAWN como sustituto automático de un archivado; por ejemplo, HIRING solo permite HIRED y OFFER_SENT no admite WITHDRAWN en la máquina de estados actual. No se cambia la política de eliminación del PR #1549. Rama independiente basada en main, sin migraciones ni despliegue.
