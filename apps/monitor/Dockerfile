# Bonded guarantee monitor. Run one container per region. Build from the repository root:
#   docker build -f apps/monitor/Dockerfile -t bonded-monitor .
# Set MONITOR_PRIVATE_KEY (and PAYER_PRIVATE_KEY) from your host's secret store.

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY apps/monitor/package.json apps/monitor/
COPY packages/core/package.json packages/core/
COPY packages/agent/package.json packages/agent/
RUN pnpm install --frozen-lockfile --filter "@aetherpay/monitor..."

COPY apps/monitor apps/monitor
COPY packages/core packages/core
COPY packages/agent packages/agent
RUN pnpm --filter @aetherpay/core --filter @aetherpay/agent --filter @aetherpay/monitor run build
RUN pnpm --filter @aetherpay/monitor deploy --prod --legacy /out

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out /app
USER node
CMD ["node", "dist/main.js"]
