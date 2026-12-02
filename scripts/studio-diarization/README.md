# Piloto local de diarización — Audio Studio

Este ejecutable NO forma parte de la aplicación web ni activa servicios. Usa Sherpa-ONNX offline, con los pesos instalados por separado y sin enviar audio a terceros. La API de referencia y ejemplo oficial:
- https://k2-fsa.github.io/sherpa/onnx/javascript-api/examples/api_speaker_diarization.html
- https://github.com/k2-fsa/sherpa-onnx/blob/master/nodejs-addon-examples/test_offline_speaker_diarization.js

## Preparación
En una estación aislada, revisar licencias, procedencia, hashes y versión compatible del paquete y ambos modelos antes de instalarlos. Instalar una versión exacta revisada de sherpa-onnx-node en un directorio separado con su package.json y lockfile; no en el proyecto Next.js. Modelos de segmentación pyannote ONNX y embedding compatibles con el ejemplo oficial. El modelo de embedding del ejemplo no constituye una validación bilingüe.

Convertir la grabación sintética completa a WAV mono PCM 16 kHz sin recortar ni alterar velocidad:
`ffmpeg -nostdin -i original.mp3 -map 0:a:0 -ac 1 -ar 16000 -c:a pcm_s16le normalizado.wav`

El piloto acepta como máximo cinco minutos y 10 MB. No truncar silenciosamente audio largo. Ejecutar con límite externo de tiempo/memoria, p. ej. Linux timeout, y sin acceso de red. No emplear archivos privados en el ensayo inicial.

`timeout 180s node scripts/studio-diarization/diarize.cjs normalizado.wav /modelos/segmentation.onnx /modelos/embedding.onnx resultado.rttm /motor-local`

El modo por defecto utiliza detección automática de grupos (-1, conforme al ejemplo oficial). Se puede añadir 3 como último argumento SOLO en una prueba controlada de tres voces conocidas. El número de clusters no acredita los roles.

## Flujo de revisión
Importar el SRT de Groq y el RTTM de la misma grabación en Audio Studio. Revisar las muestras de cada grupo, asignar Cliente, Hispanohablante e Intérprete, y corregir segmentos mezclados. El intérprete puede hablar ambos idiomas. No confundir agrupación con aislamiento de voces simultáneas. El archivo generado conserva solapamientos y usa identificadores anónimos.

## Validación
`node --test scripts/studio-diarization/rttm.test.cjs`
Estas pruebas evalúan el adaptador de salida, NO la precisión del modelo. Antes de integrar el motor en el servidor, medir DER, precisión de roles, cobertura, memoria y latencia contra varias grabaciones sintéticas anotadas de tres voces, con cambios de idioma y solapamientos. Conservar versiones/hashes y configuración para reproducibilidad. No activar producción sin revisar la congelación vigente.
