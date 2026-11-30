import type { NextConfig } from "next";

/**
 * NEXT.JS CONFIG — INTERPRETERS-API (Backend)
 * ============================================================
 * CORS: Permite solicitudes exclusivamente desde el Frontend.
 * Security: Headers de seguridad enterprise (CSP, HSTS, X-Frame).
 * Performance: Standalone output para contenedores Docker mínimos.
 * 
 * NOTA: FRONTEND_ORIGIN debe ser la URL exacta del frontend en producción.
 * En Easypanel, configúrala como variable de entorno.
 * ============================================================
 */

// API responses include credentials: never reflect an arbitrary environment
// string into Access-Control-Allow-Origin. Normalize a single exact origin.
const DEFAULT_FRONTEND_ORIGIN = "https://interpretes.rd.ibusiness.com.do";
function safeFrontendCorsOrigin(raw: string | undefined): string {
  if (!raw) return DEFAULT_FRONTEND_ORIGIN;
  // Reject whitespace/control characters BEFORE URL parsing. URL() may strip
  // newlines or tabs, which must never become an accepted security policy.
  if (/[\s\u0000-\u001f\u007f]/u.test(raw)) return DEFAULT_FRONTEND_ORIGIN;
  try {
    const url = new URL(raw);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.pathname !== '/' ||
        url.search || url.hash ||
        (url.protocol !== 'https:' &&
          !(process.env.NODE_ENV !== 'production' && loopback && url.protocol === 'http:'))) {
      return DEFAULT_FRONTEND_ORIGIN;
    }
    return url.origin;
  } catch {
    return DEFAULT_FRONTEND_ORIGIN;
  }
}
const FRONTEND_ORIGIN = safeFrontendCorsOrigin(process.env.FRONTEND_ORIGIN);
// Only complete HTTPS origins may enter CSP. Never interpolate raw env values.
function safeCspHttpsOrigin(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const candidate = raw.trim();
  if (/[\u0000-\u001f\u007f]/.test(candidate)) return fallback;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) return fallback;
    return url.origin;
  } catch {
    return fallback;
  }
}
const DEFAULT_CSP_ORIGIN = 'https://interpretes.rd.ibusiness.com.do';
const CUSTOM_DOMAIN = safeCspHttpsOrigin(process.env.CUSTOM_DOMAIN, DEFAULT_CSP_ORIGIN);
const CUSTOM_DOMAIN_API = safeCspHttpsOrigin(process.env.CUSTOM_DOMAIN_API, DEFAULT_CSP_ORIGIN);
// All three values default to the production origin: emit it once per directive
// instead of repeating sources that the browser already de-duplicates.
const CSP_EXTRA_ORIGINS = [...new Set([DEFAULT_CSP_ORIGIN, CUSTOM_DOMAIN, CUSTOM_DOMAIN_API])].join(' ');

const nextConfig: NextConfig = {
  output: 'standalone',

  // Candidate CV/identity uploads are submitted through Server Actions. The
  // Next.js default (1 MB) rejects ordinary PDF/JPEG documents before validation.
  experimental: {
    serverActions: { bodySizeLimit: '12mb' },
  },

  // Prisma debe ser external para evitar bundling en el serverless edge
  serverExternalPackages: ['@prisma/client', '@prisma/adapter-pg', 'prisma', 'pg', 'bcryptjs', 'ffmpeg-static'],

  // Asegurar que los archivos del engine de Prisma se copien en el build standalone
  outputFileTracingIncludes: {
    '/': ['./prisma/**/*'],
    // ffmpeg-static resolves its executable from a runtime filesystem path.
    // Next standalone tracing may omit that binary without an explicit include.
    '/api/admin/roleplays/library/topics/readiness': ['./scripts/ci/roleplay-library-topics-readiness.sql'],
    '/api/admin/roleplays/studio/export': ['./node_modules/ffmpeg-static/ffmpeg'],
    '/api/admin/roleplays/studio/silences': ['./node_modules/ffmpeg-static/ffmpeg'],
  },

  /**
   * CORS + SECURITY HEADERS
   * --------------------------------------------------------
   * Aplicados a nivel de Next.js para TODAS las respuestas.
   * Los headers CORS en /api/* son el primer escudo; el middleware
   * maneja el preflight OPTIONS explícitamente.
   */
  async headers() {
    const baseCsp = [
              "default-src 'self'",
              "script-src 'self' 'unsafe-eval' 'unsafe-inline'",
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data: blob:",
              "font-src 'self'",
              `connect-src 'self' https://kzbkygppplknynrwmtmf.supabase.co wss://kzbkygppplknynrwmtmf.supabase.co ${CSP_EXTRA_ORIGINS}`,
              "media-src 'self' https://kzbkygppplknynrwmtmf.supabase.co blob:",
              "frame-ancestors 'none'",
              "base-uri 'self'",
              `form-action 'self' ${CSP_EXTRA_ORIGINS}`,
            ].join('; ');

    return [
      {
        // CORS headers para assets estáticos (fuentes, imágenes)
        source: '/_next/static/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Access-Control-Allow-Methods', value: 'GET,OPTIONS' },
        ],
      },
      {
        // CORS headers para API routes — restrictivo al frontend
        source: '/api/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: FRONTEND_ORIGIN },
          { key: 'Access-Control-Allow-Methods', value: 'GET,POST,PUT,PATCH,DELETE,OPTIONS' },
          { key: 'Access-Control-Allow-Headers', value: 'Content-Type, Authorization, X-Requested-With' },
          { key: 'Access-Control-Allow-Credentials', value: 'true' },
          { key: 'Access-Control-Max-Age', value: '86400' },
        ],
      },
      {
        // Security headers para todas las páginas
        source: '/:path*',
        headers: [
          { key: 'X-Powered-By', value: '' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-DNS-Prefetch-Control', value: 'on' },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(self), geolocation=()',
          },
          {
            key: 'Content-Security-Policy',
            value: baseCsp,
          },
        ],
      },
    ];
  },
};

export default nextConfig;
