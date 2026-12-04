# Erica CFO Labs API image (Railway or any container host).
# Build context is the repo root:  docker build -f apps/api/Dockerfile .
# Railway: set the service variable RAILWAY_DOCKERFILE_PATH=apps/api/Dockerfile.
# No secrets are baked in: every setting comes from env vars at runtime (src/config/env.ts).
FROM node:22-slim
ENV HUSKY=0 CI=true
RUN corepack enable
WORKDIR /repo

# Install only the API and its workspace dependencies (pnpm version from packageManager).
COPY . .
RUN pnpm install --frozen-lockfile --filter "@nacre/api..."
RUN pnpm exec turbo run build --filter=@nacre/api

ENV NODE_ENV=production
WORKDIR /repo/apps/api
# Railway passes PORT; the API falls back to it when API_PORT is unset.
EXPOSE 4000
CMD ["node", "--import", "./dist/observability/instrument.js", "dist/server.js"]
