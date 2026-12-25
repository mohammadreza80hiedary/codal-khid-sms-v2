# syntax=docker/dockerfile:1

# ==================== Stage 1: Build Client (dist/) & Server (dist-server/) ====================
FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

COPY index.html tsconfig.json tsconfig.server.json vite.config.ts metadata.json server.ts ./
COPY src ./src
COPY server ./server

RUN npm run build \
  && npm prune --omit=dev

# ==================== Stage 2: Production Runtime ====================
FROM node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/data

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server
COPY --from=builder /app/metadata.json ./metadata.json

# Prepare persistent mount directory (/data) for SQLite DB, Codal cache, and backups.
# Note: Liara mounts persistent disks owned by root, so keeping default container user avoids EACCES on /data.
RUN mkdir -p /data/codal_files /data/backups

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist-server/server.js"]
