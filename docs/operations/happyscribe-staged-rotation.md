# Preparación aislada de rotación HappyScribe (no activar en producción)

El almacenamiento actual usa `enc:v1:<iv>.<tag>.<body>` (base64url, AES-256-GCM, IV de 12 bytes, tag de 16). La protección de guardado existente rechaza el reemplazo si no puede descifrar el registro original. No desactivar esa protección.

El módulo server-only `src/lib/roleplay/happyscribe-rotation-plan.ts` es deliberadamente puro y no está conectado a la aplicación. Valida las dos claves, autentica el ciphertext original, exige una clave diferente y un token de proveedor diferente, cifra el reemplazo con IV aleatorio y verifica localmente el resultado. Devuelve dos ciphertexts privados para una futura comparación y escritura condicional; nunca autoriza activación. Las pruebas usan únicamente material sintético. No imprimir, copiar a GitHub, enviar al navegador ni serializar planes reales. La limpieza de buffers es de mejor esfuerzo; JavaScript no permite borrar cadenas inmutables.

## Requisitos de una futura operación de producción

1. Contener la exposición y los despliegues externos; verificar acceso administrativo, backups protegidos y recuperación. No reutilizar una clave o token comprometidos.
2. Inventariar consumidores, mantener la integración y el fallback bajo control, preparar una credencial nueva y verificar su acceso a la organización con un chequeo privado de solo lectura. El módulo no valida credenciales contra el proveedor.
3. Diseñar una operación independiente y auditada con autorización explícita, bloqueo/serialización y compare-and-swap sobre el ciphertext original, sin modificar otras preferencias. Resolver de manera coordinada el cambio de clave en todas las instancias y el cambio del registro; el código actual solo lee una clave. Evitar que instancias con la clave antigua y nueva compitan. No confundir el plan en memoria con una transacción.
4. Validar descifrado y conectividad desde la aplicación, revocar el token anterior según el plan de contención, y comprobar que el acceso anterior ya no es válido. Un rollback de disponibilidad no debe reactivar una credencial comprometida. Si no se dispone de la clave original, detener el flujo y definir una sustitución controlada con respaldo y autorización, sin borrar el registro a ciegas.
5. No desplegar ni ejecutar esta preparación con secretos reales durante la congelación. Este PR no implementa un comando operativo, cambios de esquema, API, rotación efectiva ni recuperación de claves perdidas.
