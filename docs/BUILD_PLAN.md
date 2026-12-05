# Nacre — Build plan

Each milestone ends with: typecheck + lint + tests green, a commit, and a short report.
Do not start a phase without explicit approval.

## Phase 1 — Developer API, all providers + BYOK (target 6–8 weeks)

**M1. Repo foundation**
- pnpm + Turborepo monorepo, TS strict, ESLint, Prettier, Vitest, Husky pre-commit.
- `docker-compose.yml`: Postgres, Redis. `.env.example`, Zod env validation.
- `apps/api` Fastify skeleton with health route, pino logging, error handler.
- `apps/web` Next.js skeleton with Tailwind + shadcn/ui.
- CI (GitHub Actions): install, typecheck, lint, test.
- ✅ Done when `pnpm dev` runs both apps and CI passes.

**M2. Auth & accounts**
- Prisma schema for User, Account, ApiKey, AuditLog. Migrations + seed.
- Signup/login/logout (Argon2id), sessions, CSRF, optional TOTP 2FA, email verification
  (pluggable mailer, console in dev).
- API keys: create (shown once), list, revoke; hashed storage.
- Web: signup, login, keys page.
- ✅ Integration tests for all auth/key routes.

**M3. Inference gateway + router (OpenAI-compatible providers)**
- Model, ModelAlias, Provider, ProviderModel tables; seed Together AI (incl. Pearl-
  subsidised model — VERIFY name), OpenRouter, OpenAI (all `resaleAllowed=false` by
  default; admin flips after review).
- `packages/providers` with the adapter interface + `openai_compat` adapter and fixtures.
- `packages/router` with model/alias resolution, capability filtering, scoring, circuit
  breaker; 100% unit tested.
- `GET /v1/models`, `POST /v1/chat/completions` (stream + non-stream, tools, JSON mode),
  OpenAI error shapes, retries before first token, rate limits.
- ✅ The official `openai` Node and Python SDKs work by only changing `baseURL` and key
  (add an e2e test using the Node SDK against a mock upstream).

**M3b. Native adapters: Anthropic + Gemini**
- `anthropic` and `gemini` adapters per ARCHITECTURE (system prompt, multi-part content,
  images, tools, stop reasons, streaming, usage), built from current official docs.
- Contract tests with recorded fixtures for each: plain, stream, tool call, image, error.
- ✅ Same OpenAI SDK test suite passes against Claude and Gemini models (via mocks in CI,
  plus a manual live smoke test script using real keys from env).

**M3c. BYOK**
- ProviderCredential + AccountSettings; envelope encryption; add/test/rotate/delete UI.
- Credential resolution + `byok_first|byok_only|platform_only` policies; resale gating.
- BYOK usage: meter tokens, charge `platform_fee` per plan; invalid key handling (no
  silent fallback to paid platform key).
- ✅ Tests: BYOK key never appears in any API response, log line or error report;
  provider with `resaleAllowed=false` is unreachable without BYOK.

**M4. Metering, credits & billing**
- UsageEvent, LedgerEntry, StripeEvent. Holds in Redis; idempotent debits.
- Stripe Checkout for credit top-ups ($10/$25/$100/custom), webhook → ledger credit.
- Stripe subscriptions for BYOK plans (Free / Pro / Team) with request quotas.
- Insufficient balance → 402 with OpenAI-style error.
- ✅ Tests: concurrent requests can't overspend; duplicate webhook doesn't double-credit.

**M5. Developer dashboard**
- Model catalogue page (all models, prices, capabilities, which are BYOK-only).
- Provider keys (BYOK) page and routing settings.
- Overview (balance, spend today/30d), usage charts by model/key/provider, request log (metadata
  only), billing history, playground (chat UI calling own API), docs page with code
  snippets (curl, Node, Python).
- ✅ A new user can sign up, top up, create a key and make a call in < 5 minutes.

**M6. Hardening & launch**
- Admin console: providers, models, prices, accounts.
- Observability (OTel, Sentry), backups, load test (k6) at 50 rps streaming.
- Terms, privacy policy placeholders, status page link.
- ✅ Load test passes, p95 overhead added by gateway < 50ms.

## Phase 2 — Compute network + web wallet (target 6–8 weeks)

**M7. Pearl chain service** — run `pearld` on regtest/testnet in docker compose;
resolve ARCHITECTURE VERIFY 1–2; indexer worker; `/wallet/*` routes.
✅ Can fetch UTXOs/history and broadcast on regtest.

**M8. `packages/wallet-core`** — resolve WALLET VERIFY 1–6 first; keys, addresses,
tx build/sign, amount utils; test vectors from official `prlwallet`.
✅ Tx built by wallet-core is accepted by regtest node.

**M9. Web wallet UI** — create/import, vault, receive, send, history, mistake-proofing
rules, strict CSP route. ✅ All 7 mistake-proofing rules have tests.

**M10. Miner onboarding** — Miner model, miner console, register endpoint, model
declaration, health checks, spot-check suite, trust score.
✅ A rented-GPU Pearl vLLM miner (VERIFY 4) passes onboarding on testnet.

**M11. Miner traffic + earnings** — router includes miners under share caps;
earnings ledger; miner dashboard (requests served, earnings, trust).
✅ Simulated load splits per policy; earnings reconcile with usage events exactly.

**M12. Payouts** — payout signer service, weekly batches, min threshold, address-change
hold, admin approval for first payouts. Start with PRL payouts; USDT later.
✅ End-to-end payout on testnet with audit trail.

## Phase 3 — Miner agent (target 4 weeks)
**M13.** `apps/agent` (Python): one-line installer, Docker image, detects GPU, runs Pearl
vLLM miner, outbound WebSocket to Nacre for job dispatch (no inbound ports), heartbeat,
auto-update, local status page. ✅ Fresh Ubuntu + NVIDIA box joins network in < 15 minutes.

## Phase 4 — Mobile wallet & conversions
**M14.** Expo wallet app reusing `wallet-core`, secure-store vault, biometrics.
**M15.** Conversions via licensed third party (after legal review).
**M16.** External security audit before public mobile release.

## Phase 5 — GPU marketplace (approved 2026-12-04; docs/proposals/GPU_MARKETPLACE.md)
**M17.** Product emails (Resend): payout address changes, rejected BYOK keys.
**M18.** Listings at the owner's price (≤ list price), price-aware routing, 5 % commission
on top of the network fee, public marketplace page, miner console listing panel.
✅ Developers pay the listing price; earnings reconcile; delisted endpoints get no traffic.
**M19.** Listing fee: 5 USD/month in ETH on Robinhood Chain, verified on-chain; listing is
live only while paid; pro rata refunds through an admin queue (keys stay offline).
**M20.** Nacre mining pool: Pearl Stratum v1 server, share verification with Pearl's own
verifier, block reward split in the coinbase (90 % to miners by shares, 10 % to Nacre).
✅ Built 2026-12-05 (`apps/pool`, Go): Stratum server, PPLNS split in the coinbase,
maturity tracking, public `/pool` page and miner console panel. Not yet run against live
miners or mainnet; see docs/SETUP.md §13.
