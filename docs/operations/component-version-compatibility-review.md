# Revisión de compatibilidad de componentes — NO-GO de producción

## Alcance y evidencia

Comparación del código registrado en Easypanel, `b69855b48397b0a315bfe802bdde68c1371603a3`, con `1227cb545f0d10951b392b37ef1e87dbee58a942`: 140 commits por delante, cero por detrás. El SHA registrado en el panel no acredita la imagen ni el proceso efectivo. La comparación de rutas y blobs no es una prueba de coexistencia de runtimes.

- No aparecen cambios en `interpreters-api/`, `scripts/roleplay-audio-worker.ts`, dependencias compartidas del worker copiadas por Dockerfile, esquema Prisma, migraciones originales o archivos de dependencias en la comparación.
- Los Dockerfiles API y worker, `prisma/schema.prisma` y los lockfiles raíz/API coinciden por blob. El contexto común `.dockerignore` y los controles de construcción/publicación sí cambiaron. No inferir que dos construcciones producirán el mismo digest; las imágenes base, entorno y herramientas pueden variar.
- Las rutas Next.js de inicio de Roleplay y archivado/restauración de biblioteca sí cambiaron. El inicio de candidatos exige ejercicios completos y añade condiciones al compare-and-set; la biblioteca conserva respuestas de escritura confirmada aunque falle la invalidación de caché.

## Contrato HTTP de inicio de Roleplay

| Ruta Next.js | Respuesta histórica de éxito conservada | Diferencia deliberada |
| --- | --- | --- |
| POST /api/roleplay/start | success, data.sessionId, data.baseAudioUrl (string o null) | 409 para ejercicio incompleto antes de transición, validación de acceso o cookie |
| POST /api/roleplay/session/[id]/start | success, data.sessionId, data.status, data.resumed (boolean) | 409 para ejercicio incompleto al iniciar o reanudar |

Se añaden ocho casos con los handlers actuales y dependencias simuladas: dos para invitación y seis para inicio directo. Se verifica la forma exacta de las respuestas de éxito históricas, privacidad Cache-Control/Vary, cookie de invitación, rechazo de un ejercicio parcialmente incompleto y ausencia de escrituras en el rechazo. Las pruebas no ejecutan binarios históricos, navegador antiguo ni servicios combinados. El guard no demuestra que el audio sea reproducible.

## Matriz de coexistencia pendiente

| Combinación | Evidencia disponible | Estado |
| --- | --- | --- |
| Frontend candidato + API registrada | Revisión de fuentes y contratos de inicio Next.js | No verificada en runtime |
| Frontend registrado + API candidata | Fuentes API sin cambios observados | No verificada en runtime |
| Worker registrado + productores candidatos | Fuentes worker y schema sin cambios observados | No verificada en runtime |
| Worker candidato + productores registrados | Fuentes worker y schema sin cambios observados | No verificada en runtime |
| Rollback de frontend | La revisión anterior no tiene el guard de candidato añadido | Riesgo de regresión; no asumir seguro |

Para ensayar la matriz, obtener imágenes verificadas por digest de ambas revisiones, usar una copia sintética representativa del esquema real (incluida su deriva), configuración exclusiva de prueba y proveedores simulados. Verificar autenticación, sesión, API, estados/claims de cola, Storage y rechazo de ejercicios incompletos. No dirigir pruebas hacia producción. No restaurar la versión histórica si vuelve a permitir un ejercicio incompleto; seleccionar una revisión de recuperación que conserve la protección o mantener contención y escalar.

Las ocho comprobaciones CI y la aprobación operativa siguen siendo obligatorias. Persisten los bloqueos de Auto Deploy externo, identidad efectiva, digests recuperables, respaldo real, credenciales y reconciliación Prisma. Este informe y sus pruebas no autorizan publicación, migración, rollback ni despliegue.
