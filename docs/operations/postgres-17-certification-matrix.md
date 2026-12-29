# Matriz de certificación PostgreSQL 17 — preparación local

Estado: preparada; ejecución bloqueada hasta disponer de una instancia PostgreSQL 17.6 descartable. No usar `DIRECT_URL` de Supabase/Easypanel. Las pruebas deben usar datos sintéticos y terminar con rollback o destrucción de la instancia.

| Área | Verificación aislada requerida | Criterio de aceptación | Estado |
|---|---|---|---|
| Prisma y migraciones | `prisma validate`/`generate` y despliegue de migraciones sobre DB vacía PG17.6 | Sin drift, errores de catálogo ni cambios destructivos | BLOCKED |
| Asignaciones masivas | crear, reclamar en concurrencia, reintentar y revertir una asignación sintética | Un propietario efectivo; retry idempotente; no fuga entre intérpretes | BLOCKED |
| Quick Log | crear una llamada sobre periodos abiertos/cerrados, subminuto y error entre escrituras | Mantener la contabilidad vigente de cada ruta; periodo liquidado no cambia; rollback sin asiento parcial | BLOCKED |
| Idempotencia durable | aplicar ambos SQL staged; replay, payload distinto, clave simultánea desde dos conexiones, pérdida de respuesta | Exactamente un bundle contable por clave/owner; mismo payload devuelve el resultado original; conflicto distinto; rollback atómico | BLOCKED |
| Transacciones Serializable | carreras de llamada/ledger y escritura paralela | Conflicto serializable acotado y seguro; sin duplicados ni éxito parcial | BLOCKED |
| Constraints y ownership | CHECK de fuente/digest, FKs individuales y compuesta, RLS sin policy cliente | Insert inválido y referencia cruzada rechazados; catálogo clasifica `complete`; tras rollback clasifica `absent` | BLOCKED |
| Reconciliación financiera | competir pago/reconciliación, replay y rollback | Sin doble pago; estado y totales coherentes; errores revertidos | BLOCKED |
| Nóminas | liquidar periodo sintético y competir con Quick Log/ajuste/revocación | Datos liquidados inmutables según regla vigente; reintento estable | BLOCKED |
| Worker | arranque, claim de trabajo, expiración/reclaim y fallo/reinicio | Claim único, recuperación durable, sin doble procesamiento ni pérdida de ownership | BLOCKED |
| Recuperación de trabajos | detener worker entre claim y commit, reiniciar y reintentar | Estado terminal o reanudable conforme al contrato existente; sin side effects duplicados | BLOCKED |

## Harness disponible

`scripts/verify-call-submission-idempotency-migration.ts` valida la propuesta staged dentro de una transacción que revierte y restringe el destino a PostgreSQL aislado. El despliegue de CI existente referencia una imagen por digest cuya versión mayor no se ha acreditado aquí. Por eso su PASS histórico no demuestra PG17.6. No se cambió esa imagen ni se ejecutó Docker.

## Writer Quick Log aislado

El contrato puro `src/lib/call-submission-idempotency.ts` valida UUIDv4, calcula la huella versionada y clasifica replay/conflicto. `src/lib/isolated-quick-log-writer.ts` implementa ahora el flujo detrás de un adaptador SERIALIZABLE, sin imports desde las rutas activas. Las pruebas sintéticas cubren creación/mapping atómicos por contrato, replay, payload conflictivo, unique race observado después del rollback y conflicto serializable sin mapping. El adaptador certificado deberá insertar `CallSession`, `ProductionLog`, `CallProductionEntry` y el mapping en una sola transacción real. No inventa una clave en el servidor por cada reintento. Las carreras de dos conexiones siguen pendientes hasta tener PG17.6 descartable.

### Modelo Prisma propuesto, todavía no incorporado

El modelo escalar evita introducir navegación/consultas relacionales antes de la certificación. Las FKs y CHECKs de seguridad siguen siendo parte de los SQL staged, porque Prisma no expresa el CHECK de digest ni la FK compuesta de ownership en el modelo actual.

```prisma
model CallSubmissionKey {
  interpreterId  Int      @map("interpreter_id")
  requestKey     String   @db.Uuid @map("request_key")
  source         String
  payloadSha256  String   @map("payload_sha256")
  callSessionId  Int      @unique @map("call_session_id")
  createdAt      DateTime @default(now()) @map("created_at") @db.Timestamptz(6)

  @@id([interpreterId, requestKey])
  @@map("call_submission_keys")
  @@schema("public")
}
```

Antes de incorporarlo se requiere validar con Prisma 7.10.1 y PG17.6; revisar si las FKs custom generan drift; y conservar `ON DELETE RESTRICT`, RLS sin policy cliente y propiedad compuesta `(call_session_id, interpreter_id)`. Este bloque es especificación revisable, no una modificación de `prisma/schema.prisma`.

## Compatibilidad hacia atrás y rollback

- Las rutas actuales conservan su comportamiento y política contable. La fase de esquema no cambia consumidores ni presupone que clientes antiguos envíen una clave.
- El futuro rollout debe ser aditivo: primero DDL revisado, luego verificar el catálogo, después desplegar un writer aislado/feature-gated y finalmente habilitar clientes con clave estable por intento. Si la tabla está ausente o parcial, el writer no escribe.
- Si se revierte la aplicación tras empezar a registrar claves, conservar la tabla y mappings para evitar perder replay. No borrar DDL ni datos sin política de retención y respaldo aprobado.

## Gates independientes

La matriz requiere una instancia PostgreSQL 17.6 desechable, pruebas de dos conexiones para carreras, fixtures financieros sintéticos y evidencia de CI versionada. La compatibilidad de Prisma no certifica el worker; mocks de proveedores Auth no certifican E2E externo. No hay autorización para aplicar DDL, hacer escrituras o desplegar en producción.
