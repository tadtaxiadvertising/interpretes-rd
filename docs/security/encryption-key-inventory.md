# Inventario de claves y cifrado

Este inventario describe los consumidores encontrados en el árbol de trabajo. No acredita qué valores están configurados en producción. Las claves y los ciphertexts existentes no se migran ni se imprimen con este cambio.

| Variable o dato | Uso | Formato y riesgo de cambio |
| --- | --- | --- |
| `AUTH_SECRET` | Firma y cifrado de sesiones Auth.js. Es una clave de autenticación. | La variable explícita tiene prioridad. Se conserva temporalmente el derivado histórico de `ENCRYPTION_KEY` para no invalidar sesiones antes de coordinar el corte. Al retirar ese fallback, configurar primero el mismo valor derivado como `AUTH_SECRET` preserva sesiones. Después, una rotación a otro valor cerrará sesiones existentes. |
| `ENCRYPTION_KEY` | `src/lib/crypto.ts`, AES-256-GCM. La búsqueda del árbol no encontró consumidores activos adicionales. | Acepta 32 bytes hex o deriva SHA-256 de una frase. Ciphertext base64 con IV de 12 bytes, tag de 16 bytes y datos. No rotar hasta confirmar que ningún dato persistente depende de ella. |
| `APP_SECRET` / `NEXTAUTH_SECRET` | `src/lib/vault-crypto.ts`, cifrado de `VaultAccount.credentials`. `APP_SECRET` tiene precedencia. | AES-256-GCM, scrypt con sal fija `vault_salt_v1`, almacenamiento `ivHex:tagHex:cipherHex`. La pérdida o sustitución impide recuperar credenciales persistidas. `NEXTAUTH_SECRET` también puede estar acoplado históricamente a este cifrado. |
| `VaultAccount.credentials` | Credenciales guardadas por cuentas de titulares. | Dato persistente cifrado. No cambiar su clave ni formato sin una migración con doble lectura, escritura condicional, respaldo y restauración verificada. |
| `AUDIO_STUDIO_ENCRYPTION_KEY` | Token HappyScribe en `systemConfig`, con plan de recuperación/rotación aislado ya existente. | AES-256-GCM con prefijo versionado `enc:v1:`. La rotación preparada no activa proveedor ni escribe datos. |
| `EMAIL_PROVIDER_ENCRYPTION_KEY` | Secretos de proveedores de correo en el almacén de perfiles. | AES-256-GCM, nonce aleatorio y AAD ligado a identidad y proveedor. Formato `v1` con nonce/tag/ciphertext. No hay rotación automática. |
| `TRANSCRIPTION_VAULT_ENCRYPTION_KEY` | Credencial Groq del almacén de transcripción. | AES-256-GCM `v1`, clave hex de 32 bytes, AAD ligado a revisión. Hay utilidades de rotación aisladas y pruebas sintéticas. |
| Claves de usuario Supabase | Tokens Bearer de sesión para identidad. `actorFromBearer` verifica con `auth.getUser(token)` usando una clave pública. | Token de usuario y clave server secret son credenciales distintas. No aceptar una clave server secret como JWT Bearer ni usarla en cliente. |
| `SUPABASE_SECRET_KEY` y nombres legacy | Acceso privilegiado de servidor/worker/Storage. | Compatibilidad fase A, con precedencia del nombre nuevo y rechazo ante formato nuevo inválido. La fase B requiere rotación y acreditación coordinadas. |

## Transición de AUTH_SECRET

Fase A conserva el derivado histórico solo cuando `AUTH_SECRET` está ausente y `ENCRYPTION_KEY` existe. El propietario debe calcular el valor derivado dentro del contexto autorizado sin mostrarlo, guardarlo directamente en el gestor de secretos como `AUTH_SECRET` y verificar arranque, login, logout y reuso de sesión. No cambiar `ENCRYPTION_KEY` en esta fase. Fase B puede retirar el fallback en un cambio posterior y revisable después de probar la configuración explícita. Si se elige un `AUTH_SECRET` diferente, planificar reautenticación de todos los usuarios. Esta rama no consulta ni cambia secretos productivos.

## Verificación de correspondencia sin revelar valores

En cada servicio y gestor de secretos autorizado, comprobar solo presencia, formato y longitud esperados. Para claves históricas que pudieran abrir ciphertexts, usar un registro cifrado sintético conocido o un ciphertext de prueba no productivo y confirmar únicamente `decrypt-ok` o `decrypt-failed`. No copiar valores a terminales compartidas, logs, capturas, variables `NEXT_PUBLIC_*`, artefactos o tickets. No usar una credencial comprometida como alternativa de recuperación.

## Pruebas y límites

Los tests del motor genérico, Vault, HappyScribe, correo y Transcription ejercitan cifrado/descifrado, rechazo de clave incorrecta o tag inválido y preservación del formato con datos sintéticos. El test aislado de Auth.js comprueba la selección del secreto y el módulo RBAC ya prueba resolución de sesión y autorización. No se certifica aquí login/logout contra proveedor real, sesión persistida entre despliegues ni E2E con PostgreSQL porque Docker y una instancia descartable no están disponibles. No se realiza recifrado productivo.
