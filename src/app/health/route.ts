import { NextResponse } from 'next/server';

/**
 * HEALTH CHECK — /health (ROOT FALLBACK)
 * ============================================================
 * MISSION: Keep the Easypanel container alive when the backend service 
 * (interpreters-api) is built using the root Next.js Dockerfile by mistake.
 *
 * DESIGN:
 *   1. `force-dynamic` prevents Next.js from caching this as a
 *      static page during the build phase.
 *   2. Returns 200 with `{ status: "healthy" }` unconditionally.
 *      This is a PURE liveness probe — no DB, no I/O, no auth.
 *   3. The health endpoint is bypassed by the middleware (no auth,
 *      no Supabase session refresh, no CORS overhead).
 *   4. The service name matches /api/health so both frontend liveness
 *      probes agree. The backend keeps its own 'interpreters-api' name,
 *      so a frontend served from the API container is still detectable.
 * ============================================================
 */

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<NextResponse> {
  return NextResponse.json(
    {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      service: 'interpretes-rd',
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    }
  );
}
