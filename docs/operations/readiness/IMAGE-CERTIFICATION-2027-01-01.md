# Certificación aislada de imágenes — 2027-01-01 UTC

**Estado de release: NO_GO.** Evidencia de CI, no identidad de producción.

- Código construido: `9300893f703b30a00fbf0cc4db00ffc6fefa1694`.
- PR de auditoría: [#1834](https://github.com/tadtaxiadvertising/interpretes-rd/pull/1834).
- Ejecución: [53098957186](https://github.com/tadtaxiadvertising/interpretes-rd/actions/runs/53098957186).
- El merge de auditoría `ee98ba633130a018cd31b0cb82398200765351b0` solo sustituye un workflow temporal por otro. No se acredita un despliegue.
- Las imágenes se construyeron en runners aislados mediante el adaptador CI con bases fijadas, no en el VPS. Frontend empleó configuración sintética.
- Trivy 0.77.0, archivo oficial verificado por SHA-256. Base de vulnerabilidades descargada en cada ejecución. Alpine 3.25.1.

| Componente | Job | Hora de resumen Trivy (UTC) | Image ID (sha256) | Manifest digest (sha256) | Hallazgos Trivy | SBOM | APK | Comparaciones APK |
|---|---|---|---|---|---:|---:|---:|---:|
| Frontend | 164427319559 | 06:15:10 | 66d5815fc913552c1116f0ffe7fe21cf7af94c289fbf6f878832082e72825f0d | 7166ebaaf029c08ba9ab46a2838849bf7f86fb4bde63cb992e9e482150fef8d6 | 0 | 90 | 32 | 156 |
| API | 164427319625 | 06:13:08 | c65da9cc2fd49bd6e300d15c1785a7618c6e91555a1e80c791fb246dd3985c56 | f59b38cd4bd307769f53523bb8a753557d16d1c57baf60a5c974a7a587d5c274 | 0 | 282 | 32 | 156 |
| Worker | 164427319230 | 06:13:54 | 88c6c83741ba83a2d72a27a4fd8283096f560a81fe23f32093198b47fe3af8c7 | 5574f64df365c2a2ad9482fde87bbd7c389aba1c4a088c7a747bedd53471e60e | 0 | 148 | 21 | 81 |

Trivy detectó paquetes de sistema y de lenguaje; los tres jobs aprobaron sus gates de integridad, inventario y severidad. La advertencia de que Alpine 3.25 no figura en el listado EOL de Trivy persistió. Se contrastaron las versiones APK instaladas contra SecDB oficial v3.25 (main: 306 registros; community: 526 registros), con comparación nativa de versiones. No se detectaron candidatos de avisos pendientes entre los orígenes comparados: frontend y API, 12 orígenes cada uno; worker, 6. Este contraste no es garantía de cobertura exhaustiva: la lógica usa avisos con versiones corregidas conocidas y CVE reconocibles, no todos los defectos potenciales ni avisos sin corrección.

## Artefactos de evidencia

| Componente | ID de artefacto | SHA-256 del ZIP registrado por GitHub | Expiración UTC |
|---|---|---|---|
| Frontend | [18385890411](https://github.com/tadtaxiadvertising/interpretes-rd/actions/runs/53098957186/artifacts/18385890411) | a0d040b06285e474d6f7a63a5b6594e1c19c108e87d14a6fa7f0d7457b13d8e6 | 2027-01-15 06:15:15 |
| API | [18384029723](https://github.com/tadtaxiadvertising/interpretes-rd/actions/runs/53098957186/artifacts/18384029723) | 2085d8d5020d82b52ddfd0a72d2ba1f9d23d6ae60f1dc91032adc4a05814dff2 | 2027-01-15 06:13:14 |
| Worker | [18385826634](https://github.com/tadtaxiadvertising/interpretes-rd/actions/runs/53098957186/artifacts/18385826634) | 2ed663e62bb92564f1c3b4abc43ca18af87c438a2ea799e936f61662c0e3ff6b | 2027-01-15 06:13:59 |

Los hashes de ZIP son metadatos de GitHub, no una verificación independiente de los archivos descargados. El operador debe conservar los informes íntegros antes de la expiración. Esta nota no reemplaza los SBOM ni los JSON originales.

## Gates pendientes

- Identidad efectiva de contenedores, Image ID, RepoDigest y procedencia en Easypanel.
- Disparadores externos, Auto Deploy, watchers y contención.
- Configuración y pruebas reales de autorización, conexiones y permisos.
- Evidencia de artefacto de rollback y ensayo de reversión.
- Aprobación de lanzamiento controlado. No publicar imágenes ni desplegar por este informe.

Se retira el workflow temporal de auditoría para evitar mantener una comprobación ligada a un SHA anterior. No modifica aplicación, configuración productiva ni reglas de protección.
