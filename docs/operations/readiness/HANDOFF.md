# Handoff de continuidad

Fecha: 2026-12-28 UTC. Mantener NO_GO.

Worktree existente: rama `codex/recovery-certification-20261227`, checkout bajo `C:/Users/Arismendy/.codex/worktrees/recovery-certification/interpretes-rd`. La base anterior del handoff fue `aa572e049cdafb2c8df3a2babd8500926037b91d`; commits locales anteriores `0fe002214` y `3cd52214d`. Esta continuación agregó commits locales `c86eb9f26` (#1765), `13ae40b28` (#1693) y `35bd67c85` (guards de calendario). SHA final probado de código: `35bd67c85`. Mantener cambios locales aislados.

No repetir los cuatro workflows aprobados en el mismo SHA salvo que un cambio los invalide. No volver a consultar pantallas que renderizan valores de entorno. Revisar presencia y configuración con herramientas que redaccionen en origen.

## Siguiente tarea exacta

Completar mapa de autorización #384 en las rutas API y Server Actions restantes que solo tienen revisión estática. Mapear callers, fuentes de credencial y ownership. Añadir pruebas negativas de credenciales mixtas donde falten. No cambiar guardas sin defecto reproducible.

El handoff con token reusado tuvo regresión antes/después y su suite focal pasó 54/54. #1693 protege transiciones, audio, borradores y foco. Nueve suites relacionadas pasaron 189/189. Chromium real pasó a 390/768/1280 en 3/3 con fixtures sintéticos y capturas sanitizadas, sin certificar portal autenticado. La autorización de calendario pasó 4/4 y bloquea Prisma en intentos no autorizados. `npm run lint` pasó con siete warnings ya clasificados. `npm run build` pasó. Los commits anteriores a la actualización documental son `c86eb9f26`, `13ae40b28` y `35bd67c85`. No hubo push ni deploy.

La asignación masiva y su preflight/eligibilidad pasaron 142/142. La transacción vuelve a comprobar candidatos y sesiones bajo locks ordenados. No se ejecutó una carrera real contra PostgreSQL porque el guard del verificador requiere un endpoint local desechable en puerto 5432, ocupado actualmente por un servicio no clasificado. Audio worker lease/heartbeat/polling pasó 24/24 unit tests. El script CI cubre crash/recovery, pero esa integración no se repitió fuera de CI.

La revisión de #634 confirmó 56/56 pruebas focales para llamada terminada, Quick Log API/Server Action y validación/error. `addManualCall` admin solo escribe `CallSession`, pendiente de política. Los dos Quick Log cuentan con ledger transaccional, pero no request-key duradero entre envíos distintos; SQL staged sigue desconectado. No se intentó DDL ni consulta de datos reales.

QA y revisiones pasaron 86/86, baja/historial 44/44, y menú/roster 10/10. La evidencia completa no cubre sesión de portal autenticada ni contrato de trigger en producción.

## Bloqueos que no se deben resolver por atajo

No fusionar a main ni desplegar durante incertidumbre de Auto Deploy. No rotar secretos sin mapa de consumidores, clave recuperable y plan de invalidación. No migrar roles/RLS en Supabase. No exportar datos reales ni restaurar en producción. No activar cron o webhooks.

Mantener documentos de este directorio al final de cada ciclo material.

## Actualización 2026-12-28

SHA de código de aplicación certificado localmente `8d55983c0631ce0b5becbab17017519a73d3617f`. Los commits documentales posteriores no tocaron código de aplicación. Se conservó el worktree y el freeze. Commits del ciclo anterior `98428cb80`, `69ebc3d85`, `21a7c5e5a`. Commits nuevos `147ac15d5` para el servicio transaccional bulk probado en PostgreSQL y `8d55983c0` para retirar un JWT estático con claim `service_role` de `scripts/check_schema.py`. El script ahora solo acepta loopback y una clave provista por el entorno. No se usó el JWT, no se consultó la API remota y no se rotaron secretos.

La integración bulk pasó en PostgreSQL descartable, cinco repeticiones de tres solicitudes concurrentes por repetición, además de retry, elegibilidad mutable entre operaciones, rollback y ownership candidate/interpreter. La suite focal de la ruta y publisher pasó 111/111. El worker conserva evidencia previa de lease/recovery PostgreSQL sobre código sin cambios. Falta el verificador de la imagen compilada porque su wrapper permite ejecución solo en GitHub-hosted CI.

La build Next.js local y las tres builds Docker del SHA final pasaron. La API final habló con PostgreSQL synthetic y pasó `/health`, `/ready`, `/api/version`. El frontend final pasó `/api/health`, `/api/version`, `/login`. Playwright local de boundaries anónimos y VersionGuard pasó 4/4. Autenticación de proveedor real o aislado sigue bloqueada por ausencia de cuentas/proyectos de test. No usar credenciales de Supabase ni Auth.js de producción.

`npm audit --audit-level=high` reportó cero vulnerabilidades en el lockfile raíz y en el lockfile API. SBOM CycloneDX de dependencias está en el directorio privado descrito en el paquete de revisión. El comando de Docker no ofrece `docker sbom` y no se cargó una herramienta de escaneo remota. Por ello la cobertura de CVE de paquetes OS y el SBOM integral de imagen son BLOCKED.

La suite Vitest completa se interrumpió tras más de 15 minutos sin resumen, después de observar al menos 15 fallos en seis suites ajenas al diff de FFmpeg/exportación/navegación. Registrar como BLOCKED y aislar esas pruebas en el próximo ciclo. No trasladar la evidencia de un SHA previo al SHA actual salvo a rutas que permanecieron idénticas.

Próximas acciones necesarias

1. El propietario debe tratar el JWT histórico retirado como potencialmente comprometido y coordinar invalidación/rotación con un plan de continuidad. No reintroducirlo en repositorio, logs, bundles ni env de prueba.
2. Ejecutar proveedor Auth.js y Supabase en infraestructura aislada con secretos sintéticos y completar #384 por handler, rol, ownership, revocación y procesos.
3. Ejecutar el verificador exacto del worker en GitHub-hosted CI y aislar los seis grupos de fallos Vitest hasta obtener un resumen completo.
4. Completar SBOM de imagen y análisis CVE local/offline que incluya paquetes base.
5. Completar S21/S22/S23, Auto Deploy externo, backup/restore independiente, identidad productiva, staging aislado y autorización operativa. Mantener NO_GO. Sin push ni deploy.

## Checkpoint 2026-12-28 — NO_GO

Rama aislada `codex/recovery-certification-20261227`. Código de aplicación probado y usado para las imágenes: `fdd5c5b1f4da26ecd79b65ed15012c4a89b16bea`. Suite completa Vitest PASS (640 archivos, 6,164 pruebas; 8 archivos/24 pruebas omitidas por guards existentes), lint PASS con 7 warnings, build PASS. Las seis suites que fallaban aisladamente pasaron 39/39 después de reparar la instalación local de `ffmpeg-static`; no hubo cambio de lockfile.

Se construyeron y probaron localmente las imágenes frontend/API/worker. Los IDs, SBOM, escaneo CVE, hallazgos Gitleaks y límites están en el informe privado `C:\Users\Arismendy\.codex\worktrees\interpretes-rd-image-final-20261228\FINAL-IMAGE-CERTIFICATION.md`. Bloqueador concreto: worker conserva 1 CVE crítico y 11 altos según Trivy, además de los hallazgos de severidad menor. El verificador de runtime exacto del worker sigue limitado a CI GitHub-hosted.

El escaneo del historial encontró candidatos de credenciales; el informe privado y la secuencia de rotación están en `C:\Users\Arismendy\.codex\worktrees\interpretes-rd-secret-scan-20261228\incident-report-private.md`. Ninguna credencial se validó o rotó. No se imprimen valores en documentación del repositorio. Auth #384 permanece parcial y falta E2E de proveedores aislados. #634/#643/#679 no habilitan escrituras financieras ni decisiones de política.

No push, merge, publicación, deploy, DDL, escrituras de datos productivos ni rotación. No rehabilitar workflows congelados. No marcar `READY_FOR_CONTROLLED_RELEASE` mientras persistan los bloqueos anteriores.
