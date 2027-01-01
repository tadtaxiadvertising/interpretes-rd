# Matriz de certificación PostgreSQL 17 — preparación local

Estado: harnesses Quick Log e idempotencia, schema staged y Roleplay upload-reservation ejecutados contra una instancia local descartable PostgreSQL 17.12, con servidor efectivo verificado por `server_version_num=170012`. La producción observada es 17.6, por lo que la diferencia de patch level queda documentada. Las pruebas usaron datos sintéticos y limpiaron sus fixtures/esquema. Nunca usar `DIRECT_URL` de Supabase/Easypanel.

## Contrato del esquema productivo observado

Evidencia administrativa read-only del supervisor indica PostgreSQL 17.6 y ausencia de `public.call_submission_keys`. `call_production_entries` tiene siete columnas, PK en `call_session_id`, checks no negativos de minutos/llamadas, y no tiene FKs declaradas. La consulta agregada reportó cero filas. Esto no acredita consistencia funcional ni justifica backfill.

La migración versionada `20261111090000_call_production_ledger` coincide con esas columnas, checks y ausencia de FKs; el comentario declara ledger append-only y sin backfill histórico. No se agregará FK automáticamente. Antes de proponer relaciones se debe estudiar borrado/retención de `CallSession`, `Interpreter` y `ProductionLog`, propiedad del intérprete, fecha de producción, conciliación y preservación de historial. Hasta entonces estos aspectos quedan como riesgos de integridad pendientes.

Los predicados locales examinados para fixtures son exactos: `unique_active_call` es único parcial por `call_sessions.interpreter_id WHERE ended_at IS NULL`; `unique_manual_log_per_day` es único parcial por `(production_logs.interpreter_id, date) WHERE status = 'Manual'`. Los otros índices/constraints reportados por el supervisor son PKs, unicidad de `payroll_records.reconciliation_hash` y unicidad de `(interpreter_id, period_start, period_end)`. Las pruebas no deben recrear índices con predicados distintos ni duplicar estas garantías.

La migración de asignaciones versionada requiere `btree_gist` y define `assignments_no_overlap` como exclusion constraint sobre intérprete, cuenta y rangos de fechas semiabiertos, usando `daterange(starts_at, COALESCE(ends_at + 1, 'infinity'::date), '[)')`. La matriz conserva extensión y constraint. La prueba PG17 debe verificar disponibilidad/versión efectiva de la extensión y el rechazo de solapamiento en el fixture descartable. No trasladar ni eliminar la extensión.

| Área | Verificación aislada requerida | Criterio de aceptación | Estado |
|---|---|---|---|
| Prisma y migraciones | `prisma db push` sobre DB vacía local PG17.12 y verificador staged de idempotencia | Sync de schema y catálogo staged `complete → partial → absent`; DDL reversible por rollback | PASS LOCAL 17.12 |
| Asignaciones de cuenta | DDL exacto de la migración, fechas inclusivas, intervalos adyacentes/abiertos, FK RESTRICT y dos transacciones concurrentes | Rechazo de solapamientos, SQLSTATE 23P01, conservación de referencias y extensión | PASS LOCAL 17.12; asignaciones masivas de Roleplay siguen separadas |
| Quick Log | escritura sintética de cuatro partes, fallo tras sesión, tras actualizar ProductionLog y antes del mapping | Una transacción revierte todo; minutos, llamadas, ledger y log quedan sin cambio en fallos | PASS LOCAL 17.12 |
| Idempotencia durable | replay, payload cambiado, keys/identidades separadas, carrera de payloads distintos, retry cap inyectado y pool nuevo | Un bundle por clave/owner; replay devuelve sesión persistida; SQLSTATE ajeno 23505 no se trata como replay | PASS LOCAL 17.12; retry exhaustion real de PostgreSQL, restart del proceso y pérdida real del ACK COMMIT siguen pendientes |
| Transacciones Serializable | carrera real con dos conexiones PostgreSQL | Se observó SQLSTATE 40001, reintento acotado y un único bundle contabilizado | PASS LOCAL 17.12 |
| Constraints y ownership | CHECKs, FKs individuales/compuesta, RLS sin policy cliente | Catálogo `complete → partial → absent`; ownership cruzado y constraints inválidos rechazados | PASS LOCAL 17.12 |
| Roleplay audio / Storage references | Reservation migration, interrupted rollout/rollback, snapshot de referencias con synthetic objects y targeted transfer/integrity/signed-read/auth tests | References preserved; copy/integrity/auth logic checked with synthetic fixtures; no production object read or move | PASS LOCAL SYNTHETIC |
| Reconciliación financiera | settlement/conciliación, dos recálculos, pagos concurrentes, carreras de aprobación/pago contra refresh, tres P2002 distintos y fallo forzado posterior a ProductionLog | Sin modificación de liquidada; un pago; valores/hash preservados; rollback de todas las escrituras | PASS LOCAL 17.12; integraciones externas no certificadas |
| Generación de nómina | fuentes leídas dentro de SERIALIZABLE, set exacto de logs, mismo período concurrente, Server Action, P2002 y fallo forzado al reclamar producción | Un registro por período, logs reclamados una sola vez, sin cálculos con filas ya procesadas, rollback completo | PASS LOCAL 17.12; períodos distintos concurrentes con logs compartidos siguen pendientes |
| Worker | claims concurrentes, lease, reclaim, pérdida del propietario, retries/backoff y conversión sintética con FFmpeg | Claim exclusivo, lease recuperable, bytes sintéticos procesables y publicación cercada por ownership | PASS LOCAL 17.12; señales OS reales Linux y Docker siguen pendientes |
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

### Ejecución local reportada

- PostgreSQL 17.12 se ejecutó desde una instalación local existente en un cluster temporal independiente de loopback. El servicio Windows configurado permaneció detenido y sin cambios.
- `scripts/verify-call-submission-idempotency-migration.ts` pasó tras preparar el schema base con `prisma db push`; validó checks, ownership, RLS y rollback.
- `scripts/verify-quick-log-idempotency-postgres.ts` pasó contra tablas PostgreSQL reales con adapter `pg` aislado, fixtures sintéticos y limpieza. Observó un SQLSTATE `40001`; el escritor reintentó y persistió exactamente una llamada, un log, un ledger y un mapping. El response-loss se simuló en el límite de respuesta de aplicación después del COMMIT, y el replay se recuperó con un Pool nuevo.
- `scripts/verify-roleplay-upload-reservations-migration.ts` pasó contra PG17.12. La prueba usa metadata sintética y verifica constraints, RLS, concurrencia, rollback, retención y readiness. No lee archivos de Storage productivo ni certifica una copia real de objetos.
- `scripts/verify-audio-reference-snapshot-postgres.ts` pasó en una DB temporal separada, con paginación, concurrencia de snapshot, guard read-only, integridad de referencias y limpieza. Siete suites enfocadas de transferencia, igualdad de bytes, binding de evidencia, URLs firmadas, autorización, reintentos y recorrido de objetos pasaron 58/58 con fixtures sintéticos.
- Se corrigió el proxy de prueba de pérdida de ACK, antes fijado a puerto 5432, para usar el puerto de loopback previamente validado por `readRoleplayCreationCiTarget`. La migración privada no se aplicó a buckets reales ni se verificó una copia real de bytes desde Storage productivo.
- Al inicio de esta iteración no se habían probado reconciliación financiera, nóminas, worker ni recuperación de trabajos. Los estados parciales y bloqueados actuales se detallan debajo.
- En esta iteración la carrera real de settlement contra reconciliación observó P2034 y mantuvo `verified_minutes`, `interpreted_minutes` y `calls_attended`; la repetición de conciliación conservó cifras de origen. Dos clientes PostgreSQL compitieron por pagar el mismo registro y solo uno reclamó la transición. `paymentDate` y `paidAt` coincidieron, `transactionReference` y `reconciliationHash` se conservaron. El replay no pudo actualizar la fila.
- Se verificaron P2002 de período duplicado, `reconciliation_hash` y PK. Solo el primer caso encontró un registro para el período/intérprete consultado; los otros dos no produjeron un registro esperado. Las pruebas de Server Action confirman que P2002 sin fila exacta no se acepta como éxito.
- `refreshPayrollRecord` perdió carreras reales contra aprobación y pago, ambas con P2034, y mantuvo intactos los minutos verificados. Un trigger sintético falló el refresh después de cambiar ProductionLog. PostgreSQL revirtió `verified_minutes` y mantuvo intactos los valores de nómina. No se aplicó DDL fuera del clúster/base de pruebas descartable.
- La generación legacy ahora toma logs y calcula dentro de la misma transacción SERIALIZABLE, filtra el cálculo a los IDs no procesados y exige que todos se reclamen. En PostgreSQL pasaron la carrera del mismo período y rollback cuando falla el claim de producción. La Server Action calcula y crea dentro de SERIALIZABLE, y confirma el registro exacto tras P2002. Las solicitudes de períodos distintos con registros compartidos siguen pendientes.
- Se probó en PostgreSQL 17.12 el constraint `assignments_no_overlap` con su expresión exacta. El fixture verificó límites inclusivos adyacentes, superposición, intervalo abierto, fechas inválidas, referencias RESTRICT y una carrera de dos conexiones con un único ganador. Prisma `db push` no materializa esta exclusion constraint, por lo que el verificador la agregó con el DDL exacto solo en la DB descartable.
- Quick Log añadió payloads distintos concurrentes para la misma clave y verificó que un solo bundle quedó contabilizado y el perdedor obtuvo conflicto. Un adaptador sintético inyectó P2034 para comprobar el límite de tres intentos. La respuesta perdida se provocó después de que el helper recibiera resultado exitoso del COMMIT. No representa retry exhaustion real de PostgreSQL, pérdida del ACK PostgreSQL ni un nuevo proceso de aplicación.
- El harness completo del worker pasó lease exclusivo, recuperación, backoff/retries, agotamiento, sweep concurrente, rollback, FFmpeg sintético y publicación. Se fijó UTC solo en la base descartable y se adelantó `available_at` de fixtures nuevos para evitar carreras con el reloj. Windows sigue sin probar señales OS reales.
