<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Heed deprecation notices and follow the established project patterns.

## Dependency versions (use package.json and package-lock.json as the source of truth)

As of 2026-12-01 the repository declares the following versions. Verify the
current manifests and lockfile before changing APIs, commands or deployment
images. **Never downgrade dependencies merely to match this document.**

- **Next.js**: `15.5.29` (exact package.json dependency)
- **React**: `19.0.3` (React 19)
- **Prisma**: `^7.10.1` for `prisma` and `@prisma/client` (with `@prisma/adapter-pg`)
- **Tailwind CSS**: `^4`

## Critical Breaking Changes (Next.js 15+)

### 1. Async Dynamic Route Parameters

In Next.js 15+, `params` in dynamic route handlers (`[id]`, `[slug]`, etc.) and layouts are now a **Promise**. You must `await` them before accessing properties.

```typescript
// ✅ CORRECT — Next.js 15 asynchronous params convention
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = await params;
  const id = resolvedParams.id;
}
```

### 2. Middleware & Auth Integration

- **Current State**: `src/middleware.ts` refreshes Supabase sessions only when a Supabase cookie is present, then applies a coarse edge gate to protected page prefixes and non-public `/api/*` routes. Historical `/portal-rbac` routes are not part of this app: `src/app` has no such directory and the middleware has no `RBAC_PREFIX`.
- **Logic**:
  1. Health check and CORS preflight run before any auth I/O; the matcher excludes static assets.
  2. `updateSession(req)` from Supabase runs only when a Supabase cookie exists and the request is not an explicit API Bearer call. A refresh failure is logged without raw error details and continues; protected routes are still redirected later when no valid session remains.
  3. The edge gate accepts a refreshed Supabase session, an Auth.js session cookie (`authjs.session-token`/`next-auth.session-token` or `__Secure-` variant), or a verified Supabase Bearer token. An explicit Bearer header never falls back to a browser cookie.
  4. Role and ownership authorization remains in Server Components/Actions and API route handlers.
- **Do NOT** remove this edge gate without replacing it; route handlers still depend on it as the first authentication boundary.

### 3. Configuration (Next.js 15+)

`outputFileTracingIncludes` is a top-level config property in `next.config.ts`.

```typescript
// ✅ next.config.ts
const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["@prisma/client", "prisma", "@prisma/adapter-pg", "pg"],
  outputFileTracingIncludes: {
    "/": ["./prisma/**/*"],
  },
};
```

## Prisma 7 + pg Adapter (Singleton Pattern)

This project uses `@prisma/adapter-pg` with a raw `pg.Pool` (max 5 connections). 
- **Singleton**: Import `prisma` from `@/lib/prisma`.
- **Pool Management**: Avoid calling `prisma.$disconnect()` or `pool.end()` in standard request flows, as it will break subsequent requests with "Cannot use a pool after calling end".

## Common Troubleshooting (Memory for Agents)

### 1. Auth: UntrustedHost or MissingSecret
- Ensure `AUTH_TRUST_HOST=true` is set (automated in `src/lib/auth-rbac.ts`).
- Ensure `AUTH_SECRET` is defined in Easypanel/Env.
- If using a proxy, verify `NEXTAUTH_URL` matches the public domain.

### 2. Auth: Invalid Credentials (Email Normalization)
- `authorize()` in `src/lib/auth-rbac.ts` normalizes emails with `.toLowerCase().trim()`. 
- When creating users manually via SQL or Seed, ALWAYS store emails in lowercase.

### 3. API Security: Body Consumption
- Use `req.clone()` if you need to read the request body in a wrapper (like `withSecurity`) before passing it to the handler.

### 4. Prisma: Build Failures on CI/CD
- If Prisma fails to validate `DATABASE_URL` during `next build`, ensure the environment variable is available or provided as a dummy during build time.

## Build Output

- Output mode: `standalone`
- Runtime: `node server.js`
- Docker: Multi-stage with `node:22-alpine`

<!-- END:nextjs-agent-rules -->

# LOW-CAPACITY AGENT PRODUCTION PROTOCOL

This section is mandatory for any coding agent working on this repository, especially agents with limited context/reasoning budgets.

## Mission

Do not optimize for lines changed. Optimize for verified correctness, preserved data, predictable state transitions, and a deployable result.

The repository already contains a domain architecture for identity, onboarding, roleplay, QA, metrics, and audio. Reuse it. Do not create parallel systems.

## Hard rule: inspect before edit

Before changing code, the agent MUST inspect:

1. `AGENTS.md` and the relevant package scripts.
2. `prisma/schema.prisma` and the latest relevant migration.
3. The complete target route/service/action and its direct callers.
4. Existing tests for the same behavior.
5. Current branch/commit and CI/deploy status.

Never infer a missing function, Prisma field, route, state, or migration from memory.

## Context-budget strategy

Use a funnel, not a full-repository read:

1. **Locate**: search for the exact symbol, route, model, error, or state.
2. **Read**: read only the target file plus direct dependencies.
3. **Trace**: inspect callers and persistence boundaries.
4. **Patch**: make the smallest coherent change, normally 1 concern and <=5 files.
5. **Verify**: run the narrowest relevant test first, then the repository gates.

Do not spend context reading unrelated UI, legacy code, or generated files.

## Mandatory uncertainty protocol

If two implementations appear plausible, stop and verify the repository before choosing.

For any uncertainty about:
- identity → inspect `src/lib/identity/resolve-user.ts` and `UserProfile` relations;
- onboarding → inspect the current onboarding action/routes plus migration history;
- roleplay → inspect `RoleplaySession`, `RoleplayAccess`, `RoleplayResponse`, state transitions, and start/submit endpoints;
- database performance → inspect the query and applicable `.agents/skills/supabase-postgres-best-practices` rule before changing indexes/schema;
- deployment → inspect `.github/workflows/deploy.yml`, current commit status, and build configuration.

Never invent an API or field to make the patch compile.

## State-machine invariant

Treat the persisted database state as authoritative. Do not maintain a second frontend-only state machine.

Before adding or changing a state, produce this small matrix mentally or in the task notes:

`current state → allowed action → next state → idempotent retry result → unauthorized result`

If a transition is not represented in the existing domain, add it explicitly instead of silently accepting arbitrary status strings.

## Identity invariant

Primary identity order:

`auth identity → UserProfile.id → UserProfile.interpreterId → Interpreter.id`

Email is a repair/migration key only. Never make `email + name` the permanent identity.

Every resource endpoint MUST verify ownership or an explicit privileged role. Existence of a session/resource ID is never sufficient authorization.

## Roleplay invariant

A roleplay session has exactly one target:

`interpreterId XOR recruitmentCandidateId`

Never both, never neither.

Creation must be `create-or-resume`, not unconditional `create`.

Invitation lifecycle must distinguish:

`validate → start → consume`

Validation alone must not consume an invitation.

Submission must be idempotent and transactionally protected. A repeated submit must return a stable result rather than duplicate responses/evaluations.

## Candidate-access security gate

For candidate roleplays, an authenticated candidate identity alone is not enough. Access must bind the candidate to the exact session/invitation. A check equivalent to “session is STARTED/IN_PROGRESS” without verifying candidate ownership or a valid invitation credential is prohibited.

Do not return private candidate audio, response URLs, or evaluation data until the authorization check has succeeded.

## Database discipline

Prefer, in order:

1. existing unique constraints;
2. existing indexes;
3. `upsert` / `updateMany ... WHERE state = ...` for idempotency and atomic claims;
4. short transactions;
5. targeted aggregation/pagination;
6. new indexes only when a real query requires them.

When touching Postgres/Supabase, consult the repository skill under `.agents/skills/supabase-postgres-best-practices` and use the highest-priority applicable rule first. Do not add speculative indexes.

Never introduce a new constraint until existing rows have been audited for violations.

## Low-cost verification ladder

Do not immediately run every expensive check after every edit.

For a local logic change:

1. targeted unit test;
2. related test file/suite;
3. `npm run lint`;
4. `npm run build` only after the patch stabilizes.

For Prisma/schema changes:

1. inspect existing migrations;
2. audit incompatible rows;
3. `npx prisma validate`;
4. `npx prisma generate`;
5. targeted tests;
6. full tests;
7. build.

For deployment failures, do not guess from the UI. Inspect the exact CI/Easypanel status and error if available.

## Production gates

A change is not “done” when TypeScript compiles or a happy-path test passes.

Production readiness requires, where applicable:

- lint passes;
- tests pass;
- build passes;
- Prisma/schema validation passes;
- migration is safe and reversible/restorable;
- authorization tests pass;
- refresh/double-submit/retry/concurrency cases are covered;
- production smoke test passes;
- deployment status is green.

If a required gate cannot be executed because credentials/environment are unavailable, mark it **BLOCKED**, do not silently mark it passed.

## Regression matrix for entry routing

Verify these exact cases:

| Identity | Onboarding | Roleplay | Expected |
|---|---|---|---|
| none | — | — | `/login` |
| user | NOT_STARTED | any | onboarding |
| user | IN_PROGRESS | any | resume onboarding |
| user | NEEDS_REVIEW | any | onboarding/review |
| user | COMPLETED | INVITED | roleplay |
| user | COMPLETED | STARTED/IN_PROGRESS | resume roleplay |
| user | COMPLETED | SUBMITTED/UNDER_REVIEW | dashboard/status |
| user | COMPLETED | EVALUATED/PASSED/FAILED | result/dashboard |
| admin | any | any | admin |

## Critical current-state checks

Before claiming production readiness, explicitly re-check these repository-specific risks:

1. **EASYPANEL VERIFICADO (2026-11-29)**: el MCP de Easypanel es la única plataforma de despliegue en uso. En el proyecto `database`, `interpreters`, `interpreters-api` y `roleplay-audio-worker` están habilitados con contenedores activos y los tres apuntan a `main` en `90ffba94` (merge del PR #1385). El historial de acciones muestra despliegues manuales del usuario `ajr199417@gmail.com` en Easypanel entre las 22:08 y 22:10; los jobs de deploy de GitHub siguen `skipped` por el congelamiento (punto 6). Tras cada despliegue del frontend, una pestaña con el bundle anterior puede fallar con `Failed to find Server Action ... older or newer deployment`: es un cliente obsoleto; recargar invalidando caché. No reactivar los jobs de GitHub ni asumir que un despliegue manual ajeno fue autorizado para esta sesión.
2. **RESUELTO**: `src/lib/identity/resolve-user.ts` usa el vocabulario canónico (`DRAFT/INVITED/STARTED/IN_PROGRESS/SUBMITTED/UNDER_REVIEW/EVALUATED/PASSED/FAILED/EXPIRED/CANCELLED`) y lanza error ante un estado desconocido; el legado `PENDING` sólo se menciona en un comentario de migración. Cobertura: `src/lib/identity/__tests__/roleplay-state.test.ts` y `entry-routing-matrix.test.ts` (93/93 pruebas dirigidas PASS en este árbol).
3. **VERIFICADO**: el fallback por correo usa `interpreter.emailCorporativo` sólo cuando no existe un `interpreterId` autoritativo; nunca usa nombre ni sobrescribe un vínculo existente. Debe permanecer como reparación temporal de migración.
4. **VERIFICADO**: `checkSessionAccess` exige `identity.candidateId === session.recruitmentCandidateId` y la cookie de sesión; las rutas de invitación validan/consumen el token por hash.
5. **RESUELTO**: no existe ruta `/entry` ni grupo `(entry)`; `src/app/page.tsx` llama directamente a `resolveDestination(identity)`. La matriz de enrutamiento se prueba en `src/lib/identity/__tests__/entry-routing-matrix.test.ts`.
6. **CONGELADO**: `.github/workflows/deploy.yml` conserva validación/CI, pero los tres jobs de deploy están desactivados por código (`if: ${{ false }}`) durante el incidente de Easypanel; no rehabilitarlos sin acceso productivo verificado. Las guardas de webhook siguen fallando (`exit 1`) si se reactivan sin secreto. El congelamiento aplica a GitHub Actions; no impide los despliegues manuales que el usuario inicia desde la UI de Easypanel (registrados el 2026-11-29 a las 22:08–22:10).
7. **RESUELTO**: la auditoría de audio huérfano es read-only (`scripts/audit_orphan_audio.ts` rechaza argumentos y usa `src/lib/roleplay/orphan-mp3-inventory.ts`); `.github/workflows/orphan-audio-cleanup.yml` está desactivado y sin `schedule`. No reintroducir `--delete`, inputs de borrado ni un helper paralelo durante el congelamiento.
8. **RESUELTO (2026-11-29, autorizado)**: `interpreters-api` tenía `build.file = Dockerfile` (frontend Next.js) en vez de `Dockerfile.api`. Se cambió a `Dockerfile.api` con contexto raíz y se redesplegó (`forceRebuild=true`). Verificación: `/health` → `{"status":"ok","service":"interpreters-api"}`, `/ready` → 200 `{"status":"ready"}`, `/api/version` → `{service:"interpreters-api", buildId:"15ebd616…"}`, un solo contenedor activo. Después el usuario desplegó manualmente los tres servicios en `90ffba94` (PR #1385); el backend sigue sirviendo Express con `/health` y `/ready` 200. No se rehabilitaron los jobs de deploy de GitHub.
9. **P1 RESUELTO EN PRODUCCIÓN (2026-11-30)**: `/admin/roleplays/queue` devolvía 500 reproducible ("No se pudo cargar el administrador", digests `3523511596`/`2965854956`). Las consultas Prisma son válidas y el degradado seguro con `safeServerErrorCategory` no bastó: el payload RSC mostró los digests dentro de `onChange`/`onClick` (`$18`/`$19`). Causa exacta: esos manejadores inline vivían en el Server Component y Next los serializó como Server Actions fallidas. Se extrajeron a `src/app/admin/roleplays/queue/QueueSortControls.tsx` (`'use client'`). Cobertura: `page.error-privacy.test.tsx` (5 pruebas, incluida una que prohíbe handlers DOM en el Server Component). Commit `8b6b8fcd` publicado en `interpretes-rd` y `free-interpreters-os`, redesplegado en Easypanel y verificado en el navegador: 200, sin digests ni handlers serializados, selector y botón de orden funcionales, consola limpia.
10. **P2 RESUELTO EN PRODUCCIÓN (2026-11-30)**: `/admin/legal-agreements` producía `Minified React error #418` por `new Date(...).toLocaleString()` sin locale/zona en `src/components/admin/LegalAgreementManager.tsx`. Se centralizó `formatAgreementDate` con `es-DO` y `America/Santo_Domingo`, con fallback para fechas inválidas. Cobertura: `src/components/admin/LegalAgreementManager.date.test.tsx` (3 pruebas). Verificado en el Chrome del usuario con el build `f7d1830f`/`8b6b8fcd`: 200 y sin `#418` en consola. Quedan patrones similares en otros componentes (P3). El resto de rutas administrativas (23 en total) cargaron 200 sin errores de consola; ver detalles y mejoras P3 en `.opencode/improvement-state.md`.
11. **NO REINTRODUCIR `pool: 'vmThreads'` en `vitest.config.ts` (2026-11-30)**: la medición antigua (OBS-007) era válida para 66 archivos/769 pruebas; con la suite actual (513 archivos/4780 pruebas) `vmThreads` rompe los globals de jsdom: `ReadableStream is not defined` y 500 falsos en mocks de Prisma (66 fallos). Con el pool por defecto (`forks`), los mismos archivos pasan 24/24 y 11/11. El cambio se aplicó y se revirtió en la misma ronda.
12. **P3 PARCIALMENTE RESUELTO Y DESPLEGADO (2026-11-30)**: commit `653d0d28` en `main`: CSP sin orígenes duplicados, `/health` y `/api/health` con el mismo `service`, 404 localizado (`src/app/not-found.tsx`), `formatDate` en `es-DO`/`America/Santo_Domingo` con fallback y `README.md` sin Vercel. Verificado en producción: build `653d0d28`, token de build nuevo, `/health` 200 `service: interpretes-rd`, CSP con una sola repetición del origen, `/no-existe` 404 en español, cola QA y acuerdos legales 200 sin errores de consola. Siguen pendientes los textos en inglés de algunos componentes y los `toLocaleString()` sin zona fuera de `formatDate`.
13. **FIXTURES SINTÉTICOS Y HUECOS REGISTRADOS (2026-11-30)**: añadida la capa `src/test/fixtures/platform-data.ts` (identidades, cola QA, evaluadores y métricas) y cobertura real de la ruta raíz y de la cola con filas (`src/app/page.entry.test.tsx`, `src/app/admin/roleplays/queue/page.queue-fixtures.test.tsx`; 9/9). Sin escrituras en base de datos. Pendiente de corrección: prueba directa de `createRoleplaySession`, fixture de ciclo de vida completo `validate → start → upload/confirm → submit → QA`, concurrencia con Postgres real, fechas sin zona fuera de `formatDate`/`LegalAgreementManager` y etiquetas en inglés (`Export CSV`, `Add Interpreter`, `Cancel`). Detalle en `.opencode/improvement-state.md`. `npm run build` PASS; `npm test` completo queda **BLOQUEADO** por 18 fallos preexistentes en 12 archivos no tocados y timeout de workers bajo carga; los tests propios pasan 9/9 y la suite relacionada 127/127.

## Change-loop contract

Every task MUST execute this loop until the acceptance criteria are met:

`INSPECT → HYPOTHESIS → MINIMAL PATCH → TARGETED TEST → RELATED TESTS → LINT → BUILD → DIFF REVIEW → SECURITY/IDEMPOTENCY REVIEW → DEPLOY STATUS → RECHECK`

If a step fails:

1. capture the exact failure;
2. classify it as pre-existing or introduced;
3. fix only the blocking cause;
4. repeat the loop.

Do not stack speculative fixes on top of an unverified failure.

## Stop conditions

Stop changing code when:

- acceptance criteria are met;
- all applicable production gates are green;
- no known high-severity authorization/data-integrity issue remains;
- the diff is minimal and explainable;
- remaining blockers are external and explicitly documented.

Do not keep refactoring merely because another improvement is possible.
