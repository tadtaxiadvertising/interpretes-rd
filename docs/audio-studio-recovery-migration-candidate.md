# Audio Studio: candidato de migración de respaldo exclusivo

Estado: experimento aislado, desactivado. No es una autorización de despliegue.

## Decisión

El guardado v1 usa localStorage y comparación optimista de bytes. Web Locks coordina únicamente a quienes solicitan el mismo bloqueo. Una pestaña con código anterior puede ignorarlo. Por tanto, no se recomienda activar el piloto actual sobre la clave v1 esperando exclusión completa.

El candidato separa la clave de almacenamiento y el nombre del bloqueo. El formato JSON interno sigue siendo v1; el sufijo isolated-v2 identifica el protocolo candidato, no el formato. Una versión antigua que escriba o elimine únicamente la clave v1 no afecta la nueva. No protege frente a localStorage.clear(), eliminación de datos del navegador, scripts arbitrarios del mismo origen ni fallos de cuota.

## Importación explícita

1. Revisar el respaldo anterior, seleccionar la grabación original y verificar su huella, tamaño y duración.
2. Solicitar consentimiento específico para copiar el respaldo revisado a la nueva ranura. No importar automáticamente al iniciar el editor.
3. Obtener el bloqueo candidato sin espera y comprobar que la ranura de destino esté vacía y los bytes v1 sigan siendo los revisados.
4. Reconstruir únicamente los campos admitidos por el validador de recuperación. Conservar confirmaciones, exclusiones, posición y recibos compatibles.
5. Escribir la copia. Nunca eliminar ni modificar v1 como efecto de importar. Un fallo de cuota debe conservar el original.

La comparación v1 no es atómica con el guardado v2: la copia corresponde a la versión revisada, no necesariamente a la última escritura v1. No combinar ni sincronizar ambas historias automáticamente. Si el operador vuelve a una versión anterior, v1 puede haber quedado desactualizado.

## Condiciones pendientes para una adopción real

- Revisar el inventario completo de lectores y escritores, incluyendo editor, formulario, recibos, limpieza, navegación interna, retorno y recuperación.
- Implementar y probar todos los caminos de lectura, escritura y eliminación sobre la nueva ranura, bajo un único protocolo coordinado. El prototipo actual solo importa.
- Diseñar una selección explícita de respaldo, manejo de ambas copias, aviso de divergencia, eliminación individual y completa y política de retención. No ampliar la persistencia de información editorial sin consentimiento.
- Diseñar la vuelta a una versión anterior: exportación y recuperación explícita del proyecto más reciente, advertencia de que v1 puede ser antiguo, sin fallback automático ni pérdida silenciosa. No copiar encima de v1 sin verificación y autorización.
- Validar navegación real de Next.js, StrictMode, recarga, pestañas suspendidas, almacenamiento no disponible, ausencia de Web Locks y pruebas de publicación aisladas.
- Confirmar que no hay audio, referencias privadas ni datos identificables en el respaldo. No registrar contenido de respaldos en telemetría.
- Exigir CI completo, revisión humana y autorización explícita independiente para cualquier activación o despliegue. No habilitar por URL ni preferencia local.

## Criterio de parada

Si la grabación no coincide, el respaldo cambió, la ranura está ocupada o no existe soporte de bloqueo, no copiar. Si el almacenamiento falla, preservar v1 y ofrecer exportación del proyecto maestro. El candidato no se conecta al editor ni al formulario hasta resolver estas condiciones.
