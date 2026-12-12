# AetherPay API image. Build from the repository root:
#   docker build -f apps/api/Dockerfile -t aetherpay-api .
#
# Two outputs in one image:
#   /app      the API (production dependencies only)       CMD: node dist/server.js
#   /migrate  the db package with the Prisma CLI           run: node /migrate/node_modules/prisma/build/index.js migrate deploy
# Run migrations as a release / pre-deploy step, not on every container start.

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo

FROM base AS build
# Manifests first, so the dependency layer is cached across source changes.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/core/package.json packages/core/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/mcp/package.json packages/mcp/
COPY packages/router/package.json packages/router/
# Dev-only workspace deps of the API (its tests use them); install needs their manifests.
COPY packages/agent/package.json packages/agent/
COPY packages/server/package.json packages/server/
RUN pnpm install --frozen-lockfile --filter "@aetherpay/api..." --filter "@aetherpay/db"

COPY apps/api apps/api
COPY packages/core packages/core
COPY packages/contracts packages/contracts
COPY packages/db packages/db
COPY packages/router packages/router
COPY packages/mcp packages/mcp
COPY packages/agent packages/agent
# Only the runtime workspace deps (the API's dev deps, agent and server, are not built).
RUN pnpm --filter @aetherpay/core --filter @aetherpay/contracts --filter @aetherpay/agent --filter @aetherpay/mcp --filter @aetherpay/router --filter @aetherpay/db --filter @aetherpay/api run build

# Self-contained production bundle of the API (workspace packages copied in).
RUN pnpm --filter @aetherpay/api deploy --prod --legacy /out \
 && pnpm --filter @aetherpay/db deploy --legacy /migrate \
 && cp -r packages/db/prisma packages/db/prisma.config.ts /migrate/

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production PORT=4000
WORKDIR /app
COPY --from=build --chown=node:node /out /app
COPY --from=build --chown=node:node /migrate /migrate
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
