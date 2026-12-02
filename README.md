# Nacre

One OpenAI-compatible API for every AI model, a Pearl (PRL) compute network, and a
non-custodial PRL wallet. See [`docs/`](docs/) and [`CLAUDE.md`](CLAUDE.md).

## Requirements

- Node 22 (`.nvmrc`; ≥ 20.12 works), pnpm 10 (`corepack enable`)
- Docker (for Postgres + Redis), or Postgres 16 and Redis 7 running locally

## Getting started

```bash
pnpm install
pnpm dev          # copies .env.example → .env if missing, starts docker compose, runs api + web
```

- API: http://localhost:4000/health
- Web: http://localhost:3000

## Commands

| Command          | What it does                                    |
| ---------------- | ----------------------------------------------- |
| `pnpm dev`       | Postgres + Redis (docker) + all apps in watch   |
| `pnpm build`     | Build every package and app                     |
| `pnpm typecheck` | `tsc --noEmit` everywhere                       |
| `pnpm lint`      | ESLint (type-aware) everywhere                  |
| `pnpm test`      | Vitest everywhere                               |
| `pnpm format`    | Prettier write                                  |

`pnpm db:migrate` and `pnpm db:seed` arrive with M2.

## Layout

```
apps/api         Fastify API (inference gateway, dashboard API, wallet chain API)
apps/web         Next.js dashboard
packages/shared  Shared Zod schemas and types
docs/            Product, architecture, wallet, build plan, decisions
```
