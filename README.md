# Nacre

One OpenAI-compatible API for every AI model, a Pearl (PRL) compute network, and a
non-custodial PRL wallet. See [`docs/`](docs/) and [`CLAUDE.md`](CLAUDE.md).

## Requirements

- Node 22 (`.nvmrc`; ≥ 20.12 works), pnpm 10 (`corepack enable`)
- A Supabase project (database + auth) — see [`docs/SETUP.md`](docs/SETUP.md)
- Docker (for Postgres + Redis), or Postgres 16 and Redis 7 running locally
- `NACRE_MASTER_KEY` in `.env` (`openssl rand -base64 32`) — encrypts provider keys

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
| `pnpm db:migrate` | Create/apply migrations (dev)                  |
| `pnpm db:deploy`  | Apply migrations (CI/prod)                     |
| `pnpm db:seed`    | Idempotent seed (`SEED_ADMIN_EMAILS=…`)        |

### Providers and keys (until the admin console, M6)

```bash
pnpm providers list
pnpm providers set-key openrouter        # paste the key on stdin; stored encrypted
pnpm providers resale openrouter on      # founder decision after reviewing terms
```

`pnpm db:seed` creates the catalogue from `apps/api/prisma/catalog.seed.json` (verified
sources and dates inside). Nothing is reachable until a provider has a key and resale on.

Manual live check against a running API (spends a few tokens):

```bash
NACRE_API_KEY=nk_live_… pnpm --filter @nacre/api live-smoke auto-cheap
```

Manual live check of a single adapter with a real provider key (spends a few tokens):

```bash
ANTHROPIC_API_KEY=… pnpm --filter @nacre/providers live-smoke anthropic <model>
GEMINI_API_KEY=… pnpm --filter @nacre/providers live-smoke gemini <model>
```

Integration tests need a Postgres database whose name ends in `_test`
(default `postgresql://nacre:nacre@localhost:5432/nacre_test`, override with
`TEST_DATABASE_URL`).

## Layout

```
apps/api         Fastify API (inference gateway, dashboard API, wallet chain API)
apps/web         Next.js dashboard
packages/shared  Shared Zod schemas and types (canonical OpenAI chat format)
packages/router  Provider selection, scoring, circuit breaker (pure, 100% covered)
packages/providers  Upstream adapters: openai_compat, anthropic (Claude), gemini
docs/            Product, architecture, wallet, build plan, design, setup, decisions
```
