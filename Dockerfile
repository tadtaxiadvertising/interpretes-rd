# ============================================================
# INTÉRPRETES RD — STABLE MULTI-STAGE DOCKERFILE
# Target: Easypanel (Docker/VPS ~457MB RAM) — STANDALONE BUILD
# ============================================================

FROM node:22-alpine AS deps
RUN apk add --no-cache libc6-compat openssl && \
    apk upgrade --no-cache busybox busybox-binsh ssl_client
RUN npm install --global npm@12.2.3
WORKDIR /app

COPY package.json package-lock.json ./
# Reject an undersized VPS before npm/prisma/Next.js can exhaust the host.
COPY scripts/ci/assert-build-memory.mjs ./scripts/ci/assert-build-memory.mjs
RUN node scripts/ci/assert-build-memory.mjs
COPY prisma ./prisma/
RUN npm ci --legacy-peer-deps

FROM node:22-alpine AS builder
RUN apk add --no-cache openssl && \
    apk upgrade --no-cache busybox busybox-binsh ssl_client
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

RUN ./node_modules/.bin/prisma generate

ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_APP_ROLE

ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL
ENV NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_APP_ROLE=$NEXT_PUBLIC_APP_ROLE

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=2048"

RUN node scripts/ci/assert-build-memory.mjs
RUN node scripts/ci/build-next.mjs
# Apply the CI-validated check to every Docker build, including Easypanel.
# Compare only this build and its standalone artifact; never log keys.
RUN node scripts/ci/inspect-server-actions.mjs --verify-package . .next/standalone

FROM node:22-alpine AS runner
RUN apk add --no-cache libc6-compat openssl curl && \
    apk upgrade --no-cache busybox busybox-binsh ssl_client && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_OPTIONS="--max-old-space-size=340"

# Optional build provenance supplied as Docker build arguments by Easypanel.
# When not configured, /api/version reports null rather than a fabricated ID.
ARG GIT_SHA=""
ARG BUILD_TIMESTAMP=""
ENV GIT_SHA=${GIT_SHA}
ENV BUILD_TIMESTAMP=${BUILD_TIMESTAMP}

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nextjs:nodejs /app/certs ./certs

# The admin Audio Studio spawns ffmpeg at runtime. Prove it was traced into
# the production standalone image and can execute under Alpine + libc6-compat.
# Fail the image build, not the first administrator export request.
RUN test -x ./node_modules/ffmpeg-static/ffmpeg && \
    ./node_modules/ffmpeg-static/ffmpeg -hide_banner -version >/dev/null

# Independent offline identity; no application startup or runtime secrets.
COPY scripts/ci/web-image-identity.mjs /opt/interpreters-image-identity.mjs
RUN chmod 0444 /opt/interpreters-image-identity.mjs && \
    GIT_SHA="$GIT_SHA" node /opt/interpreters-image-identity.mjs write frontend

USER nextjs

ARG PORT=3000
ENV PORT=$PORT
ENV HOSTNAME="0.0.0.0"

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -f http://localhost:${PORT}/api/health || exit 1

CMD ["node", "server.js"]
