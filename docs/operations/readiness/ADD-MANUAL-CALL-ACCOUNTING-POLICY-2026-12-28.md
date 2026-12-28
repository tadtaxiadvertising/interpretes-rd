# Decisión pendiente para `addManualCall`

Estado 2026-12-28. Propuesta de política, sin cambio de comportamiento contable.

## Política observada

La Server Action `addManualCall` exige rol admin, valida intérprete, inicio, duración y nota, toma una tarifa vigente como snapshot y crea un `CallSession` con duración, hora de fin y costo calculado. La duración se lleva a segundos enteros. El costo se redondea a dos decimales.

El flujo no crea `ProductionLog` ni `CallProductionEntry`. Este hecho coincide con la historia de #634. La interfaz denomina la operación “Registrar llamada manual”, pero no define si la llamada es facturable, ajuste, importación histórica o registro operativo. El nombre de UI no es una decisión contable. Se conserva el comportamiento actual.

## Alternativas para el propietario

| Opción | Definición | Consecuencia |
|---|---|---|
| A. Registro operativo | `addManualCall` documenta una llamada para seguimiento. No modifica producción ni nómina. | Mantiene el comportamiento actual. La vista debe identificar que el registro no genera pago. |
| B. Llamada facturable | Sólo una operación con evidencia externa de llamada completada y autorización explícita actualiza sesión, `ProductionLog` y ledger. | Requiere una transacción, clave estable, una única entrada por sesión, tarifa snapshot y pruebas de reintento/concurrencia. Puede cambiar importes elegibles para nómina futura. |
| C. Ajuste de llamada previa | El ajuste referencia el `CallSession` original y registra autor, motivo y delta. No reescribe silenciosamente el evento original. | Requiere modelo de auditoría y reglas de reversión. Debe distinguir corrección de una segunda llamada. |
| D. Registro incluido en nómina | Una llamada cuya producción ya fue importada o liquidada se conserva sólo como referencia y no vuelve a sumar producción. | Requiere comprobar el ledger y estado de liquidación por ID estable antes de mutar. Una colisión o estado desconocido falla cerrado. |

## Decisiones requeridas antes de cualquier cambio

1. Confirmar qué evidencia convierte una llamada manual en facturable y quién puede aprobarla.
2. Definir si la hora operativa es inicio, fin o fecha provista por el sistema de origen.
3. Definir zona horaria de negocio. Propuesta para evaluar, `America/Santo_Domingo`, preservando el instante con zona y derivando la fecha operativa explícitamente.
4. Definir reglas de redondeo. El código actual redondea duración a segundos y costo a centavos a partir de segundos y tarifa snapshot. No se debe cambiar sin una regla aprobada.
5. Determinar el tratamiento de tarifas históricas, llamadas con tarifa cero y tarifa faltante.
6. Definir el vínculo de auditoría para ajustes y el control de acceso requerido.
7. Definir cómo se detecta una llamada ya incluida en producción o nómina y qué ocurre si la nómina se liquida durante una conciliación concurrente.
8. Aprobar retención, actor, motivo, origen, fecha y registro de auditoría.

## Controles que debe cumplir la opción elegida

- La sesión, producción y ledger se escriben en una sola transacción cuando la operación sea facturable.
- Cada intento lógico tiene clave de idempotencia estable por actor y operación. Misma clave con contenido igual reproduce la respuesta anterior autorizada. Misma clave con contenido distinto se rechaza.
- La llave del ledger se vincula inequívocamente a una `CallSession` y evita la doble contabilización.
- La fecha de nómina no se obtiene de una zona implícita del host.
- Las entradas liquidadas se protegen con una condición atómica dentro de la transacción. Un cambio concurrente a liquidado no se sobrescribe.
- Los ajustes conservan el registro original y producen una pista auditable.
- Ninguna alternativa activa writers antes de la aprobación contable, revisión DBA, respaldo verificado y despliegue compatible.

## Estado

No se cambió `addManualCall`, no se creó producción y no se modificó nómina. Las pruebas actuales validan autenticación admin, datos, tarifa y manejo de errores. Falta una decisión del propietario sobre la semántica de negocio. La idempotencia staged de #634 se probó en PostgreSQL descartable, pero no se activó en producción.

