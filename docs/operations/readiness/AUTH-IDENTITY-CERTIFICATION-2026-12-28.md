# Revisión P0 de autorización e identidad

Fecha de revisión local 2026-12-28. Estado general NO_GO.

## Evidencia administrativa

El supervisor confirmó por consulta directa a GitHub que `main` está en `b806cbd91912e715eb9b7d0f2cd694847e0c9fac` y que el ruleset `30569680 — Interpretes RD - Main protection` apunta a `refs/heads/main`. La configuración exige una revisión, aprobación del último push, invalidación de revisiones obsoletas, resolución de conversaciones, checks estrictos, protección contra eliminación y force push, sin bypass declarado. Los checks configurados son `Validate & Test`, `Prisma, TypeScript & ESLint` y `Unit tests and local Chromium E2E`.

Esto confirma la configuración administrativa. Su efecto real no se probó con un PR controlado. El HEAD local de este worktree sigue sin estar publicado y la respuesta 422 de GitHub indicó que el commit no existe allí. Eso no es un defecto del worktree. No se fusionó `main` ni se publicó una rama.

## Fronteras de identidad inspeccionadas

| Frontera | Mecanismo | Resultado observado |
|---|---|---|
| Middleware Next.js | Refresca Supabase sólo ante cookie Supabase y sin Bearer explícito. El gate de prefijos acepta sesión Supabase renovada, cookie Auth.js o Bearer Supabase verificado. | Es una barrera de entrada gruesa. Rol y ownership siguen dentro de páginas, Server Actions y Route Handlers. Se conserva. |
| `getCurrentActor` | Supabase `auth.getUser()` y fallback Auth.js con rol autorizado, identidad estable y vínculos de perfil. | Cookie/session path. Las consultas de perfil, candidato e intérprete son resolución de identidad. Email no sustituye IDs permanentes. |
| `validateAction` / `validateActionWithIdentity` | Usa `getCurrentActor` o el resolver canónico de identidad y verifica rol. | No acepta Bearer por sí solo. Los módulos legacy que exportan Server Actions usan `getCurrentProfile`, `getCurrentActor` o una verificación propia. |
| `resolveApiActor` / `guardApiAuth` | Bearer Supabase verificado cuando existe `Authorization`; cookie sólo cuando no existe ese header. | Bearer inválido, malformado o expirado no cae a una cookie distinta. Las rutas deben agregar rol y ownership. |
| Admin Route Handlers con Bearer y cookie | `validateAction('admin')` más comprobación del mismo `userId` del Bearer explícito. `resolveRoleplayCreationActor` implementa la misma regla. | Cookie-only admitido. Bearer-only no está soportado en esa familia. Identidades distintas se rechazan. |
| Roleplay de candidato | Resolver de identidad más ownership de `candidateId`, credencial/cookie de sesión e invitación donde aplica. | `checkSessionAccess` vincula candidato exacto a sesión. Validar invitación no la consume. Audio y evaluación se devuelven después de autorizar. |
| API Express | JWT HS256 Bearer-only, lookup por `RbacUser.id`, rol/email actuales y revisión de sesión. | Sin fallback a cookie. `/api/v1/users` exige `ADMIN`. Login/registro son públicos por contrato. |
| Cron | Secreto dedicado del scheduler y flags de habilitación antes de datos u operación externa. | No depende del gate de sesión del navegador. No se registran secretos. |

## Inventario de 67 Route Handlers Next.js

Los archivos fueron enumerados bajo `src/app/api`. La tabla compacta asigna el mecanismo por familia. Un nombre de ruta sin helper de auth directo puede delegar a `resolveRoleplayCreationActor`, `resolveApiActor` o a otro guard compartido. Los conteos describen inventario estático, no una afirmación de que cada permiso haya recibido una prueba independiente.

| Familia y cantidad | Rutas | Autenticación y autorización |
|---|---|---|
| Admin, 27 | `/api/admin/fix-db`, `/api/admin/happyscribe/media`, `/api/admin/happyscribe/transcriptions`, `/api/admin/notification-diagnostics`, `/api/admin/ranking`, `/api/admin/roleplay-audio-jobs/[id]/requeue`, `/api/admin/roleplays`, `/api/admin/roleplays/[id]`, `/api/admin/roleplays/creation-receipt`, `/api/admin/roleplays/eligibility`, `/api/admin/roleplays/library/[fingerprint]`, `/api/admin/roleplays/library/preview`, `/api/admin/roleplays/library/topics`, `/api/admin/roleplays/library/topics/readiness`, `/api/admin/roleplays/studio/export`, `/api/admin/roleplays/studio/silences`, `/api/admin/roleplays/studio/transcription`, `/api/admin/roleplays/studio/transcription/result`, `/api/admin/roleplays/studio/transcription/review`, `/api/admin/roleplays/studio/transcription/sources`, `/api/admin/roleplays/studio/transcription/status`, `/api/admin/roleplays/uploads/consolidate`, `/api/admin/roleplays/uploads/publish`, `/api/admin/roleplays/uploads/reserve`, `/api/admin/roleplays/uploads/status`, `/api/admin/roleplays/uploads/verify`, `/api/admin/system-readiness` | Admin cookie/actor o `guardApiAuth` con admin. En las rutas que admiten Bearer explícito, la identidad debe coincidir con el admin de cookie. Las rutas de creación usan el helper común. Ownership del objeto depende del servicio o handler específico. |
| Auth, salud y versión, 3 | `/api/auth/[...nextauth]`, `/api/health`, `/api/version` | Handlers públicos por función. No exponen datos de negocio. El handler Auth.js implementa el protocolo de autenticación. |
| Cron, 3 | `/api/cron/recruitment-email`, `/api/cron/shift-reminders`, `/api/cron/transcription-worker` | Secreto por endpoint y flags de activación. Respuestas privadas sin datos personales. |
| API v1, 18 | `/api/v1/calls/manual`, `/api/v1/interpreters`, `/api/v1/interpreters/select`, `/api/v1/interpreters/[id]`, `/api/v1/interpreters/[id]/password`, `/api/v1/interpreters/[id]/status-history`, `/api/v1/payroll`, `/api/v1/payroll/generate`, `/api/v1/payroll/pay`, `/api/v1/payroll/verify`, `/api/v1/payroll/[id]`, `/api/v1/qa`, `/api/v1/qa/pending`, `/api/v1/qa/pending-production`, `/api/v1/qa/[id]`, `/api/v1/recruitment`, `/api/v1/recruitment/[id]`, `/api/v1/sync` | `guardApiAuth` antes de operación de negocio. Las rutas financieras, QA y directorio tienen gates admin y/o ownership en su handler/servicio. `/calls/manual` mantiene auth propia y ledger transaccional. Los endpoints de consulta privada deben conservar no-store y `Vary`. |
| Roleplay y reclutamiento privado, 8 | `/api/recruitment/documents/[id]/download`, `/api/roleplay/convert-audio`, `/api/roleplay/session/[id]`, `/api/roleplay/session/[id]/opening`, `/api/roleplay/session/[id]/start`, `/api/roleplay/start`, `/api/roleplay/validate-invite`, `/api/roleplay/validate-invite-by-code` | Actor resuelto y sesión/invitación según operación. Descargas rechazan credencial Bearer no aplicable y verifican autorización antes de emitir contenido. Validación no consume invitación. |
| Dashboard, llamadas, presencia y operaciones, 8 | `/api/calls/sync`, `/api/config/incentives`, `/api/dashboard/ranking`, `/api/dashboard/roleplays`, `/api/import/csv`, `/api/presence`, `/api/presence/roster`, `/api/reconcile` | Ranking restringido a intérprete con `interpreterId`; llamadas y presencia autentican actor y aplican ownership/rol. Configuración, importación y conciliación requieren admin. |
| Reclutamiento v1 y versión | Las dos rutas de `/api/v1/recruitment` ya aparecen en API v1. | Sus colecciones y registros individuales usan guard admin y autorización de recurso en el handler. |

La enumeración de rutas se completó por archivo. Queda pendiente revisar y probar individualmente cada combinación de permisos, propiedad y respuesta de caché.

## Server Actions

Hay 50 módulos con `'use server'` bajo `src/app/actions`. Los módulos operativos y de negocio llaman `validateAction` directamente o delegan a `getCurrentProfile`/`getCurrentActor`. `roleplay.ts` también usa `resolveCurrentIdentity`. `candidate-email-binding.ts` usa la sesión Supabase, referencia de postulación firmada y vínculo candidato explícito. `admin-users.ts` usa Auth.js y checks admin propios.

Módulos inventariados, agrupados por dominio:

- Administración y cuentas: `account-rates`, `admin-account-assignments`, `admin-account-platforms`, `admin-accounts`, `admin-assignments`, `admin-clients`, `admin-companies`, `admin-company-csv`, `admin-company-reports`, `admin-onboarding`, `admin-reconciliation-reviews`, `admin-users`, `legal-agreements`, `payrates`, `settings`.
- Identidad, onboarding y perfil: `auth`, `candidate-email-binding`, `onboarding`, `profile`, `status`, `interpreters`.
- Llamadas, producción, QA y nómina: `calls`, `quick-log`, `production.actions`, `qa`, `qa.actions`, `payroll`, `payroll.actions`.
- Roleplay y audio: `audio-studio-settings`, `roleplay`, `roleplay-audio`.
- Reclutamiento y documentos: `recruitment`, `recruitment-directory-search`, `recruitment-documents`.
- Comunicaciones, monitoreo y correo operativo: `alerts`, `email-database-readiness`, `email-history`, `email-pilot-preflight`, `email-pilot`, `email-provider-readiness`, `email-provider-vault`, `email-vault-pause`, `interpreter-logs`, `messages`, `monitoring`, `notification-email-budget`, `notification-repair`, `notifications`, `operational-email`, `transcription-credentials`.

Cada exportación necesita matriz de rol y ownership propia. La enumeración no demuestra que todas las exportaciones de cada archivo hereden el guard antes de leer o escribir. Esa verificación sigue abierta para la incidencia #384.

## API Express y cuentas locales

Rutas montadas en `interpreters-api/src/app.ts`:

- `/api/auth/login` y `/api/auth/register` son públicas; `/api/auth/me` usa `authGuard`.
- Todas las rutas `/api/v1/users` pasan por `authGuard` y `authorize('ADMIN')`.
- `/api/v1/calls/manual` es una respuesta pública 410 sin acceso a DB.
- `/api/v1/production/manual-entry` exige token y admin, y responde 410 sin escritura.
- `/health`, `/ready` y `/api/version` son probes públicos. Readiness consulta el estado del servicio y no concede autorización.

`RbacUser` no contiene un campo de desactivación. Login no revisa un estado de cuenta, y `authGuard` resuelve la identidad por ID y exige igualdad de rol, email y revisión. La ruta `DELETE /api/v1/users/:id` ejecuta `prisma.rbacUser.delete`. La relación `VaultAccount.holder` usa `onDelete: Cascade`, y `VaultAttachment` también puede ser cascada. Ese endpoint puede borrar datos vinculados. No se invocó. El contrato de baja/revocación debe resolverse antes de exponerlo como mecanismo de offboarding.

La Server Action `deleteUserAccess` ya evita self-revocation, el admin protegido, una identidad legacy coincidente por correo y fallos de verificación. Si procede, borra Supabase Auth y luego `UserProfile` en pasos separados. Es un flujo multi-proveedor que puede quedar parcialmente completado. No se ejecutó. La baja de intérprete también falla ante histórico, identidad legacy dudosa o verificación no disponible. No se ejecutó.

## Pruebas de autorización

`src/lib/api-auth.bearer-precedence.test.ts` ahora tiene 7 pruebas. Cubre cookie-only, Bearer inválido, Bearer expirado junto a cookie admin, header malformado, Bearer válido, candidato Bearer junto a cookie admin y 401 para Bearer inválido con cookie admin. Las pruebas nuevas verifican que un token expirado no inicia consultas de identidad de negocio y distinguen las consultas de perfil/candidato/intérprete que forman parte de la resolución del Bearer candidato.

`src/app/api/admin/roleplays/eligibility/route.test.ts` cubre Bearer de intérprete con cookie admin, identidad de otro admin, Bearer inválido y coincidencia de admin. `src/lib/identity/__tests__` y suites de acceso a roleplay cubren ownership por ID y sesión. La suite no prueba aún de forma integral todos los handlers ni la ausencia de caché en cada respuesta privada.

## Hallazgos y estado

- No se encontró fallback de un Bearer inválido a una cookie distinta en los helpers revisados.
- Se confirmó separación entre métodos Bearer-only, cookie-only y admin cookie más Bearer coincidente. No se introdujo una capa de autenticación nueva.
- No existe estado canónico de cuenta deshabilitada para `RbacUser`. No es posible certificar el caso “cuenta deshabilitada” sin decidir estado, persistencia, revocación, migración y transición. No se agregó un campo ni migración.
- Las bajas multi-proveedor y los borrados físicos son riesgos de integridad. Se conservaron datos y no se hizo ninguna baja.
- La prueba negativa de identidades administrativas distintas ya existe en eligibility, pero falta ampliar matrices a otros endpoints admin y Server Actions.
- #384 sigue abierta. Falta matriz exhaustiva de ownership y `Cache-Control`/`Vary` por handler, pruebas negativas por endpoint y una revisión completa de acciones con consultas/escrituras antes y después de la autorización.

