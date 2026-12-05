# CLAUDE.md — Nacre project rules

## What this repo is
Nacre: OpenAI-compatible AI inference API + Pearl (PRL) compute network + non-custodial
PRL wallet. Full context lives in `docs/`. Read the relevant doc before working on an area.

## Stack (do not change without asking)
- Monorepo: pnpm workspaces + Turborepo, TypeScript strict everywhere (`"strict": true`,
  no `any` without a comment explaining why).
- `apps/api` — Node 20+, Fastify, Prisma, PostgreSQL, Redis (ioredis), BullMQ, Zod.
- **Supabase** (decided 2026-12-02): hosts Postgres and provides user auth (signup, email
  verification, password reset, TOTP 2FA). Fastify verifies Supabase access tokens via JWKS;
  API keys, billing, ledger and routing stay in our API. See `docs/SETUP.md`.
- `apps/web` — Next.js (App Router), Tailwind, shadcn/ui, TanStack Query.
- `apps/mobile` — Expo (React Native) wallet app — **Phase 4 only**.
- `apps/agent` — Python 3.11 miner agent — **Phase 3 only**.
- `apps/pool` — Go mining pool (Pearl Stratum v1), importing pearld's own packages —
  **Phase 5** (approved 2026-12-05). Holds no keys; pays miners in the coinbase.
- `packages/wallet-core` — pure TS library: keys, addresses, tx building/signing for PRL.
  No network calls, no logging of secrets. Runs in browser and React Native.
- `packages/router` — provider selection / routing logic, pure and unit-tested.
- `packages/providers` — one adapter per upstream API format (OpenAI-compatible,
  Anthropic, Google Gemini). Each adapter converts the OpenAI-format request to the
  upstream format and converts responses/stream chunks/errors/usage back. The router and
  gateway only ever see the internal OpenAI-format types.
- `packages/shared` — shared Zod schemas and types.
- Local dev via `docker compose` (Postgres, Redis, a Pearl node on testnet/regtest) or a
  Supabase project / Supabase CLI.
- Frontend design rules live in `docs/DESIGN.md` — follow them for every new page.

## Non-negotiable rules
1. **Never guess Pearl protocol details.** Address format, signature scheme, derivation
   paths, RPC methods, fee rules, bridge contracts: verify from the official Pearl GitHub
   repo / docs and cite the file or URL in a code comment. If you cannot verify, stop and
   ask me. Items marked **VERIFY** in docs are open questions.
2. **The wallet is non-custodial.** Seed phrases and private keys never leave the user's
   device, are never sent to the API, never logged, never stored unencrypted, never put in
   analytics or error reports. See `docs/WALLET.md`.
3. **Never write your own cryptography.** Use audited libraries only (`@noble/*`,
   `@scure/*`). Pin exact versions.
4. **Money is integers.** Store amounts as integer minor units (`BigInt` / Postgres
   `BIGINT` or `NUMERIC(38,0)`): USD in micro-dollars, PRL in grains (1 PRL = 10^8 grains,
   VERIFY). No floats for money, ever.
5. **Ledger is append-only.** Balances are derived from ledger entries; every credit/debit
   is a row with idempotency key. Never `UPDATE` a balance in place.
6. **Secrets** only from env vars validated by Zod at boot. Never commit `.env`. Provide
   `.env.example`.
7. **API keys** are shown once, stored as SHA-256 hash + visible prefix (`nk_live_abcd…`).
8. Every external call (providers, node RPC, Stripe) has a timeout, retries with backoff
   where safe, and structured error handling.
9. Tests: unit tests (Vitest) for `packages/*` and business logic; integration tests for
   API routes against a test DB. `wallet-core` must have test vectors.
10. **BYOK keys** (developers' own Anthropic/OpenAI/etc. keys) are encrypted at rest
    (AES-256-GCM, envelope encryption), decrypted only in memory at request time, never
    returned by any API after saving (show last 4 chars only), never logged.
11. Never hard-code upstream model names or prices; they live in the database and are
    managed in the admin console. Check provider API docs for current formats rather than
    relying on memory.
12. Keep it simple. No microservices beyond what `docs/ARCHITECTURE.md` lists.

## Workflow
- Work one milestone at a time from `docs/BUILD_PLAN.md`.
- After each milestone: `pnpm typecheck && pnpm lint && pnpm test` must pass, then commit.
- Update `docs/DECISIONS.md` (create it) with any decision or verified Pearl fact, with
  source link.
- If a requirement is ambiguous, ask rather than invent.

## Commands (create these)
- `pnpm dev` — run api + web + dependencies
- `pnpm db:migrate`, `pnpm db:seed`
- `pnpm test`, `pnpm typecheck`, `pnpm lint`
