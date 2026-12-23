# Custodia de claves OpenPGP para respaldos

Estado: REVIEW_ONLY. No generar ni importar una clave real en CI, el VPS, el chat ni Drive. Esta guía no autoriza exportaciones de producción.

## Separación de responsabilidades

- El custodio autorizado genera y conserva la clave privada en una estación confiable, preferiblemente desconectada. Debe protegerla con una frase de paso robusta y conservar una segunda copia protegida en un lugar independiente. Registrar responsable y procedimiento de recuperación sin registrar la frase ni la clave.
- El exportador recibe exclusivamente la clave pública. Verificar el fingerprint completo mediante un canal autenticado independiente antes de importarla en un GNUPGHOME dedicado, privado, sin claves secretas. No confiar solo en nombres, correo o ID corto. El empaquetador actual exige fingerprint OpenPGP de 40 caracteres hexadecimales mayúsculos; verificar compatibilidad, capacidad de cifrado, vigencia y revocación antes de elegir la clave. No cambiar parámetros por conveniencia sin revisión.
- El destino externo conserva exclusivamente paquetes cifrados. No almacenar la clave privada, frase de paso, certificados de revocación ni credenciales junto con ellos.
- Un segundo responsable revisa identidad, alcance y disponibilidad de recuperación. No confundir separación de llaveros con separación física de equipos o personas.

## Ensayo de recuperación previo

Ejecutar en una estación Linux de pruebas, sin claves reales:

    bash scripts/ops/verify-backup-key-custody.test.sh

El ensayo crea tres llaveros efímeros: custodio, exportador con solo la clave pública y llavero vacío no autorizado. Genera una clave desechable sin frase de paso y un desafío aleatorio de 32 bytes, cifra con AES-256 y verifica que solo el custodio puede recuperar un contenido cuyo SHA-256 coincide. Limpia los archivos temporales y agentes de prueba al finalizar normalmente. No sube nada a Drive. La limpieza ordinaria no garantiza borrado forense en todos los dispositivos.

Para acreditar la custodia real, repetir el procedimiento bajo control de los operadores autorizados, en estaciones independientes y con un desafío exclusivamente sintético, usando la clave pública aprobada. Verificar la disponibilidad de una copia de recuperación protegida de la clave privada y ensayar su recuperación en un entorno aislado. No usar el script sintético para generar la clave definitiva ni sustituir los controles físicos. No publicar el desafío, contenido descifrado ni claves en logs o issues.

Registrar en un registro privado el fingerprint público, fecha UTC, resultado del ensayo y referencia opaca de evidencia, responsable, revisión independiente, vigencia y plan de revocación/rotación. El control recovery_key_custody_and_trial del revisor de preparación exige declaración vigente de hasta 168 horas, no una garantía automática de custodia.

## Rotación y pérdida

Antes de cambiar destinatario, comprobar un nuevo desafío y conservar capacidad de recuperación de los paquetes históricos según retención. No revocar ni destruir claves históricas sin inventario y revisión del impacto. Si se pierde o compromete una clave, detener exportaciones y evaluar exposición y recuperación; no repetir cifrado ni eliminar paquetes automáticamente. Mantener la congelación de producción y seguir el procedimiento [primer respaldo real](first-real-backup-runbook.md).

La prueba sintética no verifica custodia real, frase de paso, independencia física, almacenamiento de emergencia ni restauración productiva.
