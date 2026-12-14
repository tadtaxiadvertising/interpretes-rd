# Tiempo online observado — fase de cálculo (sin activación)

El directorio /interpreters ya muestra la producción mensual registrada. No sumar CallSession, ProductionLog o las métricas de nómina al tiempo online: son conceptos diferentes.

## Evidencia actual y límite

POST /api/presence actualiza lastHeartbeat, pero no conserva cada observación. Los eventos de estado tampoco representan sesiones confiables: HeartbeatProvider y usePresence emiten pings cada 60 y 15 segundos, respectivamente; algunos no incluyen tabId. Los cambios a Online pueden sobrescribir lastOnlineAt y el cierre de pestaña no siempre llega. No reconstruir meses anteriores con esos datos.

## Contrato de cálculo

- Solo observaciones de heartbeat autenticadas por el servidor, vinculadas al intérprete por la identidad autorizada, no por un ID del cliente.
- Tiempo observado estimado = unión de intervalos entre pings consecutivos con separación de hasta 90 segundos. No contar la cola posterior al último ping, ni rellenar interrupciones mayores. Una desconexión breve dentro de ese límite puede quedar incluida; no es una medición exacta de sesión, actividad o trabajo.
- Unificar las pestañas por intérprete y eliminar timestamps duplicados. Conservar milisegundos hasta la presentación.
- Mes de Santo Domingo: inicio inclusivo a las 04:00 UTC y fin exclusivo en la siguiente medianoche local (periodos modernos desde 2001). Consultar hasta 90 segundos antes/después para cortar intervalos en límites, nunca más allá de la hora actual.
- Sin observaciones: Sin registros. Una señal aislada: Evidencia insuficiente. Error de lectura: No disponible. No confundir con un cero verificado.

## Siguiente implementación, separada y pendiente

1. Diseñar persistencia privada de observaciones o intervalos consolidados, con retención definida, costo de escrituras medido, idempotencia y concurrencia. No almacenar IP, agente de usuario ni tabId para esta métrica. Evaluar el volumen y elegir índices a partir de consultas reales.
2. Integrar captura únicamente después de autorización de la ruta existente y de identificar al intérprete. Usar reloj servidor y no degradar el contrato actual de presencia. Revisar callers efectivos, expiración de sesión y comportamiento en segundo plano.
3. Verificar en Postgres aislado la acumulación concurrente, reintentos, cambio de mes, lectura autorizada, separación de nómina y ausencia de backfill. Antes de habilitar captura, verificar migración, reversión y política de retención.
4. Integrar lectura en la tarjeta existente, con selector mensual compartido y etiqueta "Tiempo online observado (estimado)". Mostrar fecha de inicio de cobertura o evidencia insuficiente cuando corresponda. No presentar ausencias como cero ni utilizar la métrica para nómina o sanciones.

Esta fase solo incorpora lógica pura y pruebas. No modifica rutas, base de datos, permisos, producción ni interfaz. No activa la captura. No autoriza un despliegue.

## Fase 2B — persistencia propuesta (no habilitada)

El SQL de ensayo `staged-sql/interpreter-observed-online.sql` mantiene un cursor por intérprete y un agregado por intérprete/mes; no retiene cada heartbeat. Serializa con bloqueo de fila, descarta duplicados y timestamps atrasados y corta intervalos a medianoche de Santo Domingo. A diferencia del cálculo por lista ordenada, los eventos atrasados se descartan y pueden subestimar la presencia. Un reintento debe conservar el timestamp original, que se obtiene del servidor, nunca del cliente. Se almacena precisión de milisegundos. La fila mensual se crea incluso con una señal aislada: cero milisegundos con observaciones significa evidencia insuficiente, no ausencia de conexión.

No se crean roles de runtime ni permisos; el SQL ejecutado directamente termina en ROLLBACK. El verificador separado solo usa el contenedor PostgreSQL de CI con identificadores ficticios; verifica ACL incluso con defaults permisivos, RLS, límites de mes, reintentos, concurrencia y rollback.

Antes de activar: confirmar política de retención (propuesta: 12 meses de agregados y cursor únicamente mientras exista el intérprete), autorización y rol backend de mínimo privilegio; medir escrituras y contención bajo carga, determinar comportamiento de fallos de captura sin degradar presencia, y definir cobertura parcial por fecha de activación. No se concede acceso directo a clientes. No hay integración de endpoint ni UI en este PR.
