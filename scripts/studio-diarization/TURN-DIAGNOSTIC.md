# Diagnóstico de agrupación por intervención

El barrido de diarización completa en el VPS (PR #1470) no alcanzó los objetivos: ERes2Net y CAM++ detectaron dos grupos con DER 28.6205%/29.3522%; WeSpeaker detectó uno. CAM++ fue más rápido, no más preciso.

Esta prueba separa dos problemas: detección temporal y agrupación. Usa límites de referencia de la conversación consecutiva sintética, elimina roles/idiomas/texto antes de extraer embeddings, y compara agrupación de enlace completo por distancia coseno con seis umbrales. El número de grupos no se fuerza. Solo se utilizan pesos oficiales con SHA-256 verificado.

**No es una validación de segmentación automática ni un resultado generalizable a hablantes humanos.** Cualquier umbral seleccionado debe evaluarse en conversaciones independientes, con voces humanas autorizadas, límites obtenidos sin etiquetas de referencia y solapamientos. No se integra al flujo de producción ni se persisten embeddings. Ejecutar vps-turn-diagnostic.sh solo en un contenedor descartable con recursos y tiempo limitados.
