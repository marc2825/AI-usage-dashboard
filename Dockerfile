# Self-hosted dashboard (embedded PGlite by default, or any Postgres via DATABASE_URL).
#   docker build -t aiusage .
#   docker run -p 3000:3000 -v aiusage-data:/data -e SETUP_TOKEN=... aiusage
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/collector/package.json packages/collector/
COPY apps/web/package.json apps/web/
COPY apps/scriptable/package.json apps/scriptable/
COPY apps/widget-windows/package.json apps/widget-windows/
RUN pnpm install --frozen-lockfile --filter @aiusage/web...
COPY packages/core packages/core
COPY apps/web apps/web
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @aiusage/web build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 DATABASE_URL=pglite:/data/pglite PORT=3000
RUN corepack enable && useradd -r -u 10001 aiusage && mkdir -p /data && chown aiusage /data
COPY --from=build --chown=aiusage /app /app
USER aiusage
EXPOSE 3000
VOLUME /data
WORKDIR /app/apps/web
CMD ["node", "node_modules/next/dist/bin/next", "start", "--port", "3000", "--hostname", "0.0.0.0"]
