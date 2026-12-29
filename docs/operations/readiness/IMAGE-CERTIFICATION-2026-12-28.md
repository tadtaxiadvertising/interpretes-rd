# Certificación local de imágenes — 2026-12-28

## Alcance

Las imágenes se construyeron con Docker Desktop/Buildx local para el SHA `8d55983c0631ce0b5becbab17017519a73d3617f`. Los tags permanecen en el daemon local. No se publicaron imágenes ni se conectaron a Easypanel. Las variables de build y smoke fueron sintéticas.

## Identidad

| Componente | Dockerfile | Plataforma | Node | Base y digest | Manifest/Image ID | Config digest | Tamaño |
|---|---|---|---|---|---|---|---:|
| Frontend | `Dockerfile` | linux/amd64 | 22.24.0 | `node:22`, `sha256:9e8b1147e80ab337b0f2f41bfac690fea276ca07260da6131096cee403152d63`; runner `node:22-alpine`, `sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400` | `sha256:88412608a05a019af984a2807741ba8723efb75254ba663cfcc30c9d48960ebf` | `sha256:1c2d0c79eb53926e7fb5b13971de68ad4acf530455cb99e664f30f9cf9d94226` | 506,742,455 B |
| API | `Dockerfile.api` | linux/amd64 | 22.24.0 | `node:22-alpine`, `sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400` | `sha256:deee6217dc5957f637b44254f56602dbc76e67d62f8f732f663c24262d98cffc` | `sha256:1a4ad046aea6ccee94cee8cdacb7a79e581e5460477e408acfde99a391659eb3` | 786,046,879 B |
| Audio worker | `Dockerfile.worker` | linux/amd64 | 22.24.0 | `node:22-bookworm-slim`, `sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e` | `sha256:590ac1bdf0763894655e13dd5817b10f81c0f76da336836514040e39da9931d3` | `sha256:5aafeb3594f21fef1678d26b8833f8769b3c1ae52a995aa5a66a8d0b0a3387e0` | 2,375,568,928 B |

Buildx emitted provenance attestation manifests. It did not emit an SBOM attestation. Root and API `npm audit --audit-level=high` returned zero reported vulnerabilities. API Docker build also reported zero package vulnerabilities.

## SBOMs locales

Los artefactos privados están bajo `C:\Users\Arismendy\.codex\worktrees\interpretes-rd-image-audit-20261228`.

| Archivo | Tipo | Componentes | SHA-256 |
|---|---|---:|---|
| `frontend-worker-dependencies.cdx.json` | CycloneDX, dependencias npm de producción raíz | 81 | `083073556B5F6B89722731154934F928DF27C31ACBE1D95E44BB9060A1C91DC5` |
| `api-dependencies.cdx.json` | CycloneDX, lockfile npm de producción API | 94 | `258EF2A9F17F0892B40338CDC5696D405B6E72F55EC394FE32B6AAF42893EC28` |

Estos SBOMs cubren dependencias npm. No enumeran Alpine/Debian del sistema operativo. `docker sbom` no está instalado. No se usó un servicio remoto de escaneo, por lo que el análisis CVE completo de capas de SO y el SBOM integral por imagen están BLOCKED. La CLI Docker Scout disponible no se invocó porque podría requerir enviar metadatos a su servicio.

## Pruebas de contenedor

- Frontend final, ejecutado con secreto de Auth y cifrado sintéticos. `/api/health` reportó `interpretes-rd`, `/api/version` devolvió el SHA de arriba, `/login` respondió 200.
- API final, en la misma network namespace de PostgreSQL local sintético. `/health` y `/ready` respondieron correctamente, Prisma conectó y `/api/version` devolvió el SHA exacto.
- Playwright con el frontend final pasó 4/4 entre VersionGuard y límites de acceso anónimo. El teardown de E2E quedó deshabilitado y no escribió ni limpió base de datos.
- Frontend Docker comprobó que el conjunto de Server Actions del paquete coincide y que FFmpeg se ejecuta.
- Worker Docker comprobó que FFmpeg existe y ejecuta, que solo están presentes dependencias de producción y que el proceso se cierra con configuración faltante. El verificador exacto de lease/restart en imagen final no se ejecutó porque su wrapper requiere GitHub-hosted CI. La evidencia previa de lease/recovery PostgreSQL corresponde al código del worker que no cambió.
- No se verificó autenticación real, proveedor Supabase, comunicación funcional completa entre frontend/API/worker, ni persistencia de la aplicación completa. No se usaron credenciales productivas.

El tamaño observado del worker es elevado, unos 2.38 GB. No se midió el pico de CPU/RAM del BuildKit con granularidad suficiente para certificar presupuesto de host. Los builds se hicieron en Docker Desktop local con límite visible de memoria de 11.63 GiB, nunca en el VPS productivo.

## Recertificación local posterior — 2026-12-28

La certificación histórica anterior se conserva como registro de lo que se sabía entonces. Se reconstruyeron las tres imágenes desde el archivo Git limpio del SHA de aplicación `fdd5c5b1f4da26ecd79b65ed15012c4a89b16bea`. IDs, versiones, hashes CycloneDX, smoke y limitaciones de escaneo constan en el informe privado `C:\Users\Arismendy\.codex\worktrees\interpretes-rd-image-final-20261228\FINAL-IMAGE-CERTIFICATION.md`.

Trivy con base de vulnerabilidades actualizada el 2026-12-28 reportó 0 CVE en frontend, 0 en API y 231 en worker (1 crítico, 11 altos, 110 medios, 97 bajos y 12 desconocidos). Los findings del worker carecen de versión corregida en el índice descargado. Resultado de release `NO_GO`.

Gitleaks cubrió historial Git, worktree, contexto limpio, runtimes finales y artefactos de builder indicados en el informe privado. El escaneo total del `/app` del builder frontend se interrumpió por tiempo. No se afirma certificación integral de ese árbol ni del cache opaque de BuildKit. La revisión no validó la credencial histórica ni ejecutó rotación. Mantener el informe de incidente, inventarios y SBOM fuera del repositorio.
