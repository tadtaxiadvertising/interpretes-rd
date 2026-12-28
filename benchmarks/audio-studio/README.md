# Audio Studio — perfil reproducible de navegador

Este fixture monta los componentes reales StudioWaveform y FocusTimeline con estilos de la aplicación, sin Next.js, base de datos, autenticación, grabaciones reales ni peticiones externas. Utiliza Chromium y una compilación optimizada de Vite. El servidor escucha solamente en 127.0.0.1:4178.

## Ejecución local desde la raíz

Con las dependencias del proyecto instaladas:

```sh
npx playwright install chromium
npx playwright test --config benchmarks/audio-studio/playwright.config.ts
```

No requiere E2E_ALLOW_RUN ni acceso a producción: utiliza una configuración independiente que no inicia Next.js ni las pruebas E2E que requieren base de datos. La compilación queda en build/audio-studio-benchmark y los resultados en test-results/audio-studio-benchmark (ambos ignorados por Git).

## Protocolo

- 100 intervalos de metadatos y duración simulada de 12 horas.
- Ventanas completas y selección estable; ocho actualizaciones de calentamiento y 64 actualizaciones medidas del cursor.
- Mediana, p95 y máximo de duración de commits síncronos de React y de intervalos entre requestAnimationFrame.
- Deltas de contadores acumulados de Chromium (tareas, scripts, layout y estilos) y dos lecturas de heap JS. Se adjuntan muestras crudas en JSON.
- Cero nuevas lecturas de los intervalos y del archivo multimedia durante la medición; cero solicitudes externas; actualización efectiva del cursor. Estas son las condiciones deterministas de aceptación.

El tiempo de commit mide el trabajo síncrono alrededor de flushSync; no equivale a latencia total de interacción. Los intervalos de frame incluyen el ritmo de refresco y el planificador; no son FPS durante una reproducción real. Los contadores CDP no representan porcentaje de CPU del sistema y las lecturas de heap no representan pico de memoria ni memoria de audio. No se fuerza GC. Se reporta null si un contador no está disponible. No se simula decodificación de audio ni se evalúa la página editorial completa.

No hay umbrales de milisegundos dependientes de hardware. Para comparar versiones, repetir con el mismo Chromium, resolución, dispositivo y condiciones de carga, y registrar dispersión entre ejecuciones. No usar los resultados de runners distintos como comparación directa ni atribuir ahorros sin una medición de referencia.

El flujo dedicado de GitHub Actions conserva el informe y las trazas de fallos como artefactos, sin despliegues ni secretos de producción.


## Perfil de revisión de biblioteca

La entrada local `/library.html` monta LibraryPlaybackGroup, sus tarjetas y su línea de tiempo reales con 60 escenarios sintéticos. Playwright intercepta las solicitudes de WAV y devuelve PCM silencioso de 30 segundos, con soporte de rangos HTTP; bloquea cualquier otro origen. Se comprueba reproducción nativa, pausa, búsqueda con arrastre y navegación sin precarga de otros escenarios. También se prueba el tamaño táctil y la ausencia de desbordamiento a 320 y 390 píxeles en ambos temas.

El informe `library-browser-performance.json` adjunta solicitudes de audio, bytes del cuerpo de respuestas locales, métricas acumuladas del renderizador y lecturas de heap JS. Los bytes son los cuerpos servidos por el fixture interceptado, no transferencia real de Supabase ni bytes efectivamente recibidos por el usuario. El heap JS no incluye toda la memoria de audio. Las capturas son del componente aislado, no de una sesión autenticada ni de la página completa en producción.

Ejecutar únicamente el perfil de biblioteca:

```sh
npx playwright test --config benchmarks/audio-studio/playwright.config.ts library-performance.spec.ts
```

Los límites de aceptación son funcionales y deterministas; no se impone un presupuesto de CPU o memoria sin establecer primero una línea de referencia reproducible. No se necesita una base de datos, almacenamiento ni credenciales de producción.

### Primera referencia verificada — 29 de noviembre de 2026

La ejecución [46257841317](https://github.com/tadtaxiadvertising/interpretes-rd/actions/runs/46257841317), commit `f07c5f0b99d358bd4b4aa4dcb60694d29d6e09af`, superó las nueve pruebas del banco aislado. Los valores del registro `LIBRARY_BROWSER_PERFORMANCE` quedan preservados en [library-baseline-2026-11-29.json](./library-baseline-2026-11-29.json).

Se observaron cero solicitudes iniciales, una respuesta PCM de 480044 bytes para el escenario 0 y cero solicitudes externas. Las lecturas de heap JS fueron 5036288 y 7502228 bytes. Los tiempos acumulados de tareas, scripts, layout y estilos fueron 294.188, 30.99, 9.547 y 9.922 ms, respectivamente. Son observaciones de una ejecución, no umbrales de aceptación. Repetir con la misma versión del navegador, runner, resolución y procedimiento antes de evaluar dispersión; no convertir estas cifras en ahorro de transferencia, consumo de memoria nativa o coste de producción.

## Recuperación y transferencia local

La entrada `/recovery.html` monta el hook real de recuperación local con controles de prueba, dos intervenciones sintéticas y un WAV PCM16 mono de 10 segundos. Comprueba el opt-in, pausa, reanudación sin recuperar una versión antigua, actualización explícita, recarga y recuperación de las confirmaciones. Una segunda pestaña modifica el respaldo para comprobar que la reanudación no lo sobrescribe.

La prueba usa los módulos reales de planificación WAV, preparación, transferencia temporal y validación de manifiesto. Comprueba orden, idioma, tamaños, coincidencia entre presupuesto y archivos generados, SHA-256, rechazo de una alteración de igual tamaño y consumo explícito de la transferencia tras verificarla. No usa grabaciones reales ni llama a la API de creación. El informe adjunto `studio-recovery-handoff.json` recoge exclusivamente datos sintéticos.

```sh
npx playwright test --config benchmarks/audio-studio/playwright.config.ts recovery.spec.ts
```

El fixture no monta la página completa de Audio Studio ni NewRoleplayForm, no simula HappyScribe y no demuestra creación de sesiones, funcionamiento autenticado ni rendimiento de producción. Complementa, no reemplaza, las pruebas de integración de esas páginas.

## Recorrido del editor completo en Chromium

La entrada `/editor.html` monta RoleplayStudioPage real con sus componentes y estilos. Los alias del banco sustituyen exclusivamente la lectura de preferencias del servidor y next/link; se ejecutan los manejadores reales de los enlaces, pero se impide la navegación a rutas de producción. Se cargan archivos WAV y SRT sintéticos mediante los inputs reales, se clasifican los tres perfiles, se confirman dos cortes, se excluye el intérprete original y se prepara el WAV local. La transferencia se verifica únicamente después de pulsar el enlace real de asignación. Se comprueban los tamaños de los botones en 320 y 390 px y ambos temas, el contenido del manifiesto, el orden de idiomas, los tamaños de audio y la ausencia de peticiones API o externas. Se adjunta un informe sintético por resolución.

El recorrido también comprueba en Chromium la navegación por teclado entre las etapas del escritorio inmersivo a 390, 768 y 1280 px. Verifica pausa del audio al pasar a finalización, conservación de confirmaciones y cambios del borrador, y retorno del foco al botón que abre el escritorio. Guarda capturas con contenido completamente sintético en el directorio de resultados de Playwright. El fixture monta `RoleplayStudioPage` real, pero no prueba inicio de sesión, permisos del portal, DashboardShell real, Supabase ni un despliegue autenticado.

```sh
npx playwright test --config benchmarks/audio-studio/playwright.config.ts editor.spec.ts
```

Tras verificar el paquete, el fixture monta NewRoleplayForm real en el mismo documento con un intérprete sintético, sustituyendo únicamente la navegación y las props del servidor. Comprueba la importación, consumo de la referencia temporal, dos escenarios listos, foco del destinatario y selección por búsqueda sin acentos. No pulsa Crear roleplay, no simula la autenticación ni HappyScribe y no crea sesiones. No certifica el despliegue, un dispositivo físico ni la experiencia autenticada completa.

El mismo recorrido también comprueba dos casos de pérdida de la referencia antes de importar: avanzar el reloj del navegador más allá de los cinco minutos de vigencia y recargar el documento real. En ambos casos se verifica que el formulario no importe escenarios ni seleccione destinatarios, que ofrezca recuperar el proyecto y consultar sesiones existentes en otra pestaña, y que la entrada manual de archivos siga disponible. También se importa un manifiesto con un MP3 sintético guardado, se rechaza una alteración de igual tamaño por SHA-256 y se verifica que el aviso de seguimiento desconocido persiste después de otro fallo de importación. Se selecciona un destinatario ficticio y se cancela explícitamente la confirmación de una nueva asignación. No se publica ni se navega a las rutas de producción.

### Recuperación de una publicación simulada con idempotencia

Un recorrido adicional activa únicamente las props de recuperación en el fixture y captura localmente todas las solicitudes de publicación y recibo. Simula HTTP 503, recibo NOT_FOUND, recibo COMPLETED con conteo incorrecto y finalmente un recibo compatible. Comprueba que la referencia y la clave permanezcan iguales, que no se reenvíen los audios y que la sesión sintética solo se muestre tras una respuesta compatible. No se conecta al backend ni demuestra el comportamiento transaccional de la base de datos.

Otro recorrido recarga el documento tras la publicación simulada fallida y vuelve a montar el formulario sin el paquete ni el destinatario original. Conserva solo la referencia copiada por el operador de prueba. Con la creación con clave pausada y la consulta habilitada, rechaza una referencia inválida sin llamadas, restaura la válida, simula un HTTP 403 y comprueba que el borrador queda bloqueado hasta consultar un recibo compatible. El rechazo por acceso es simulado; no acredita autenticación ni permisos reales.
