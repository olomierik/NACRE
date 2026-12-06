# Decisions log

Record every decision and every verified Pearl fact here, with a source link.
Format: date — decision — why — source (if any).

## Brand and hosting

- **2026-12-04 — Public name is "Erica CFO Labs", domain ericacfo.com.** Every name users
  see (web, API error messages, Stripe product, mobile app, miner network label) now says
  Erica CFO Labs. Code identifiers stay as they were: `@nacre/*` packages, `NACRE_*` env
  vars, the `nk_live_` key prefix, the `nacre_private` schema and agent paths, so nothing
  stored or deployed has to migrate.
- **2026-12-04 — Hosting: web on Netlify (ericacfo.com, www), API on Railway
  (api.ericacfo.com).** Owner's choice. Transactional email goes through Resend from
  `no-reply@ericacfo.com`, wired into Supabase Auth SMTP.

## Guest browsing (founder request, 2026-12-05)

- **Every page opens without signing in.** The web proxy no longer redirects signed-out
  visitors from `/dashboard`. Overview (a tour), Models, Playground and Docs work for guests;
  account pages (API keys, provider keys, usage, billing, wallet, miner, security, admin)
  show what they do and a sign-in prompt (`components/dashboard/guest-preview.tsx`). The
  playground lets guests compose and asks them to sign in on Send, because requests are
  billed. The API is unchanged in what it protects: every account route still requires a
  session, 2FA where it did, and roles.
- **`GET /api/catalog/public`**: list prices and what Erica CFO Labs serves with its own
  keys; nothing about any account (`availableToYou` = served on platform keys).
- **Query cache follows the session.** `useMe` no longer refetches on mount after a failure
  (that looped a guest's page between spinner and content), and the browser resets the
  React Query cache whenever the signed-in user or their 2FA level changes, so one person's
  data never shows to the next person in the same tab.

## Repo foundation (M1)

- **2026-12-02 — Node 22 locally (`.nvmrc`), `engines.node >=20.12`.** 20.12 is the
  minimum for `process.loadEnvFile`, which we use to load the repo-root `.env` in dev.
- **2026-12-02 — TypeScript 6.0.x, not 7.x.** `typescript-eslint` 8.x supports
  `typescript >=4.8.4 <6.1.0`, so TS 7 would break type-aware linting.
- **2026-12-02 — ESLint 9.39 (maintenance line), not 10.** `eslint-config-next` pulls in
  `eslint-plugin-react`/`eslint-plugin-import`, which are not yet validated on ESLint 10.
  Revisit when they are.
- **2026-12-02 — Shared lint/TS config lives at the repo root** (`eslint.config.mjs`,
  `tsconfig.base.json`) instead of a `packages/config` package: fewer moving parts, same
  effect. `apps/web/eslint.config.mjs` extends the root config with Next.js rules.
- **2026-12-02 — Internal packages are compiled** (`tsc` → `dist`, `exports` points at
  `dist`). Turbo runs `^build` before `dev`/`typecheck`/`lint`/`test`. This works the same
  under Node, Vitest and Next without bundler-specific path tricks. In `pnpm dev` each
  package runs `tsc --watch`.
- **2026-12-02 — One error shape everywhere.** Every HTTP error from the API (both `/v1`
  and `/api`) uses the OpenAI error body `{error:{message,type,param,code}}`
  (`packages/shared/src/errors.ts`). Unknown errors become a generic 500; details are
  only logged.
- **2026-12-02 — Request ids are always server-generated** (`req_<uuid hex>`), and
  client-supplied `x-request-id` is ignored, because request ids later become
  idempotency keys for usage events and ledger debits.
- **2026-12-02 — `pnpm dev` starts Postgres + Redis via `docker compose` when Docker is
  available, otherwise assumes they're already running** (`scripts/dev.mjs`).
- **2026-12-02 — Prettier does not touch the hand-written docs** (`CLAUDE.md`,
  `README.md`, `docs/`).

## Auth & accounts (M2)

- **2026-12-02 — Supabase for database + auth (founder decision).** Supabase hosts
  Postgres and runs user auth (signup, email verification, password reset, TOTP 2FA,
  later Google login). Fastify keeps the inference API, API keys, billing and ledger. This
  replaces the ARCHITECTURE plan of our own Argon2id passwords, session cookies and CSRF;
  `User` no longer stores a password hash or TOTP secret.
- **2026-12-02 — Access tokens verified locally via JWKS (ES256/RS256 only), issuer
  `<SUPABASE_URL>/auth/v1`, audience `authenticated`; anonymous users rejected.**
  JWKS cache ≤ 10 min to match Supabase's edge cache. Sources: Supabase docs
  guides/auth/jwts.mdx ("Verifying a JWT from Supabase"), guides/auth/signing-keys.mdx,
  guides/auth/jwt-fields.mdx.
- **2026-12-02 — Server-side 2FA enforcement.** A password-only session (`aal1`) can't use
  protected routes if the user has a verified factor in `auth.mfa_factors` → 403
  `mfa_required`. Mirrors Supabase's documented restrictive-RLS pattern
  (guides/auth/auth-mfa.mdx). Fails closed if the lookup errors.
- **2026-12-04 — OpenAI-compatible responses are reduced to the OpenAI format.** A live
  OpenRouter call showed `provider` (the upstream host), `usage.cost`, `usage.cost_details`
  and `usage.is_byok` reaching customers, against "customers never see upstream costs or
  margins" (2026-12-02). The adapter now keeps only OpenAI Chat Completions fields
  (`packages/providers/src/canonical.ts`); OpenRouter's `reasoning` text is dropped too, as
  the Anthropic and Gemini adapters don't return reasoning either.
- **2026-12-04 — Upstream HTTP 402 → `upstream_insufficient_credit` (502, retryable).** The
  provider account behind the key can't pay (OpenRouter checks credit against `max_tokens`
  before running: https://openrouter.ai/docs/api_reference/errors-and-debugging). The
  gateway tries the next provider; with a customer's BYOK key it is not counted against the
  provider's health. The upstream message isn't echoed because it can include the balance.
- **2026-12-04 — The 2FA lookup goes through `nacre_private.has_verified_mfa(uuid)`.**
  Verified on our project's catalog: the `auth` schema is owned by `supabase_admin`, and
  `postgres` has `USAGE` on it without grant option, so it cannot let `prisma` into the
  schema (the old `grant usage on schema auth to prisma` was a silent no-op and every
  sign-in failed with 42501 "permission denied for schema auth"). `postgres` does hold
  `SELECT` on `auth.mfa_factors` and has `bypassrls`, so a `SECURITY DEFINER` function it
  owns (empty `search_path`, EXECUTE only for `prisma`, in a schema the Data API doesn't
  expose) sees every factor. Created by hand in the SQL Editor (docs/SETUP.md §3), not by a
  Prisma migration, because migrations run as `prisma`.
- **2026-12-02 — No CSRF tokens.** The dashboard calls the API with
  `Authorization: Bearer <access token>`, never cookies, so cross-site requests can't
  carry credentials. CORS allows only `WEB_ORIGIN`.
- **2026-12-02 — Personal account id = user id**, so concurrent first requests provision
  idempotently via upsert.
- **2026-12-02 — RLS on every table, no policies, client grants revoked.** Supabase exposes
  `public` through its Data API; only our API (table owner) may touch Nacre tables
  (guides/database/postgres/row-level-security.mdx). Enforced by `test/rls.test.ts`.
- **2026-12-02 — Prisma 7.10 (stable), not the 8.0 release candidate on npm `latest`.**
  `prisma-client` generator + `@prisma/adapter-pg`; runtime on the transaction pooler,
  migrations on `DIRECT_URL` (guides/database/prisma.mdx).
- **2026-12-02 — Tests never reset databases.** Prisma blocks `migrate reset` when run by
  an AI agent; integration tests use `migrate deploy` + per-test `TRUNCATE`, and refuse
  any database whose name doesn't end in `_test`.
- **2026-12-02 — Turborepo strict env:** runtime vars are listed in
  `globalPassThroughEnv`, `NEXT_PUBLIC_*` in `globalEnv` (they're inlined into builds).
- **2026-12-02 — Email-link redirects are relative-only** (`safeNextPath`) to prevent open
  redirects; the official Supabase sample redirects to any `next` value.
- **2026-12-02 — TOTP QR data URL is re-encoded.** supabase-js prefixes the raw SVG with
  `data:image/svg+xml;utf-8,` without URL-encoding (auth-js `mfa.enroll`).

## Inference gateway (M3)

- **2026-12-02 — Catalogue seeded only from live sources** (`apps/api/prisma/catalog.seed.json`
  records URL + retrieval date for every value): OpenRouter's public models API, Together's
  serverless model table (docs), OpenAI's pricing page, and the OpenAI SDK's default base URL.
  Notable: Together's API base is `https://api.together.ai/v1` (not `.xyz`).
- **2026-12-02 — Sell prices in the seed are placeholders:** max provider cost + 20 % (open
  models) / + 5 % (frontier), per PRODUCT.md targets, rounded up to the micro-dollar.
  Founder sets real prices in the admin console (M6). The seed only creates missing rows.
- **2026-12-02 — `openai/gpt-5.5` context capped at 272,000 tokens** because OpenAI prices it
  higher above 272K; a flat price above that would undercharge.
- **2026-12-02 — Together routes have `supportsVision: false`** — Together's serverless table
  doesn't list vision support, so we don't assume it.
- **2026-12-02 — Provider keys use envelope encryption** (Node/OpenSSL AES-256-GCM; random data
  key per secret, wrapped by `NACRE_MASTER_KEY`; AAD binds the ciphertext to its row).
  Set/clear via `pnpm providers set-key <slug>` (reads stdin, audit-logged, shows last 4 only).
- **2026-12-02 — Every provider starts with `resaleAllowed=false`; nothing is reachable until
  the founder runs `pnpm providers resale <slug> on`.** Inference is not billed until M4, so do
  not enable resale in production before M4 ships.
- **2026-12-02 — Unified model ids follow `vendor/model` (OpenRouter-style).** Aliases:
  `auto-cheap`, `auto-fast`, `auto-best` with per-alias router weights.
- **2026-12-02 — Router scoring is relative** (min-max normalised price and EWMA TTFT across
  the candidates; unknown latency = 0.5). EWMA of TTFT stands in for p95 until we have
  histograms. Circuit breaker: 5 consecutive failures, or > 20 % failures over ≥ 10 requests
  in 2 min → open 60 s; half-open allows traffic and closes on the first success.
- **2026-12-02 — Retries:** up to 3 attempts (1 + 2 retries) on retryable errors (5xx, 429,
  timeouts, upstream 401/403/404) *before the first token*. Upstream 400s are returned as-is
  (not retried, provider not penalised). After the first streamed token, failures are sent
  in-band as an SSE `data: {"error":…}` event, which OpenAI SDKs raise as `APIError`.
- **2026-12-02 — Non-streaming requests have no first-token timeout** (upstreams only send
  headers when generation completes); they're bounded by a 10-minute total timeout. Streams
  use the provider's first-token timeout (default 30 s) then a 120 s idle timeout.
- **2026-12-02 — Upstream error messages are scrubbed** of anything key-like, and upstream
  401/403 messages are never forwarded (they can contain parts of our key).
- **2026-12-02 — Only known request parameters are forwarded** (Zod strips unknown fields);
  `n` must be 1. Usage is always requested upstream (`stream_options.include_usage`) for
  metering, but the usage chunk is only relayed if the client asked for it.
- **2026-12-02 — API-key auth cache:** 60 s in Redis (including negative results); revoking a
  key deletes its cache entry immediately. Account suspension applies within 60 s.
- **2026-12-02 — Rate limits:** Redis token buckets per key and per account (env
  `RATE_LIMIT_RPM_PER_KEY` / `_PER_ACCOUNT`), atomic Lua using Redis server time; responses
  carry `x-ratelimit-*` headers and `retry-after` on 429. Per-plan limits arrive with M4.
- **2026-12-02 — Usage is logged (metadata only) until M4** persists `UsageEvent` + ledger.
- **2026-12-02 — Network:** a personal cloud environment "NACRE" was created for this repo,
  allowing openrouter.ai, docs.together.ai, www.together.ai, developers.openai.com and
  platform.openai.com for verification.

## Native adapters (M3b)

- **2026-12-02 — Claude adapter uses the official `@anthropic-ai/sdk` 1.16.0** (sends
  `anthropic-version: 2026-10-21`, `maxRetries: 0` — the gateway owns retries/fallback,
  per-call `baseURL`/key/`fetch`/abort signal). Built from the current docs on
  platform.claude.com (Create Message, streaming, structured outputs, tool use, vision,
  migration-2026-10-21); fixtures copy the documented SSE transcripts verbatim.
- **2026-12-02 — Claude: `temperature`/`top_p` are dropped, not rejected.** API version
  2026-10-21 returns 400 for sampling params on every model; OpenAI clients send them
  routinely, so returning 400 would break drop-in compatibility. Also dropped:
  penalties, `logit_bias`, `logprobs`, `seed` (no equivalent).
  Source: https://platform.claude.com/docs/en/api/migration-2026-10-21
- **2026-12-02 — Claude mapping choices:** all system/developer messages join the top-level
  `system`; consecutive tool results share one `user` message (keeps parallel tool use
  working); `json_object` → a JSON-only system instruction (Claude structured outputs need a
  schema with `additionalProperties: false`), `json_schema` → `output_config.format`;
  `reasoning_effort` → `output_config.effort` (none/minimal → low); `tool_choice: required`
  / a named function → `any` / `tool` (passed through even though newer models 400 on forced
  tool use — the upstream message is returned rather than silently weakening the request);
  `max_tokens` default 16K non-stream / 64K stream, capped at the model's limit; thinking
  blocks are not exposed; `refusal` → `finish_reason: content_filter`; prompt tokens =
  input + cache writes + cache reads.
- **2026-12-02 — Gemini adapter calls the REST API directly** (`generateContent`,
  `streamGenerateContent?alt=sse`, `x-goog-api-key` header) rather than Google's SDK:
  reuses our tested SSE/timeout code and keeps exact control of thought signatures and error
  bodies. Built from the current API reference, now hosted on aistudio.google.com (ai.google.dev
  redirects there); `generateContent` is still the documented core API (Google's guides also
  promote a newer "Interactions API").
- **2026-12-02 — Gemini thought signatures ride in the OpenAI tool-call id**
  (`call_g1_<base64url{name,id,signature}>`): Gemini rejects multi-turn function calling
  without them (`MISSING_THOUGHT_SIGNATURE`), and OpenAI clients echo only the id. Tool
  results also need the function name, which the id carries.
- **2026-12-02 — Gemini mapping choices:** remote `https` image URLs are rejected (Gemini
  takes inline data or uploaded files; fetching URLs server-side would be an SSRF vector);
  thought parts are not exposed; completion tokens include `thoughtsTokenCount` (billed as
  output), prompt tokens include `toolUsePromptTokenCount`; safety/recitation/blocklist finish
  reasons and blocked prompts → `content_filter`; a stream that closes without a finish
  reason is treated as truncated (Gemini SSE has no `[DONE]`).
- **2026-12-02 — Truncated streams are errors in every adapter** (OpenAI-compatible without
  `[DONE]`, Claude without `message_stop`, Gemini without a finish reason), so a cut-off
  answer is never reported as complete.
- **2026-12-02 — Catalogue additions:** direct `anthropic` (https://api.anthropic.com) and
  `google` (https://generativelanguage.googleapis.com/v1beta) providers; Claude Sonnet 5.5
  direct at $2/$10 (platform.claude.com pricing); `google/gemini-3.8-flash` direct +
  OpenRouter. **Google raises Gemini 3.8 Flash from $0.75/$3.75 to $1.50/$7.50 on
  2027-01-01; the seed uses the 2027 cost** so we never sell below cost. `google/gemini-3.5-flash`
  is no longer listed in Google's model docs; it stays OpenRouter-only.
- **2026-12-02 — Network:** ai.google.dev and aistudio.google.com added to the NACRE
  environment for reading Google's docs.
- **For M4 (billing):** Claude cache writes cost 1.25x (5 min) / 2x (1 h) and cache reads
  0.05–0.1x of input; usage currently folds them into `prompt_tokens`. (Resolved in M4 — see
  "Prompt caching" below.)

## Bring your own key (M3c)

- **2026-12-02 — One saved key per provider per account**, envelope-encrypted with AAD bound
  to `byok:<accountId>:<providerId>`; decrypted only in memory for the request that uses it;
  APIs return only the last 4 characters. Keys are verified with the provider (list-models
  call) before saving; a rejected key is not saved. Providers that serve their model list
  without auth (e.g. OpenRouter) can't be verified up front — a bad key there is caught on
  first use.
- **2026-12-02 — Policies:** `byok_first` (default) uses the account's key for a provider when
  it has one, otherwise the platform key; `byok_only` never uses platform keys;
  `platform_only` ignores saved keys. Platform keys still require `resaleAllowed`.
- **2026-12-02 — No silent move to paid usage.** If any provider that can serve a request has
  the account's own key (valid, rejected, or temporarily unhealthy), platform-key candidates
  are excluded unless the account turned on `allowPlatformFallback`. Account keys are tried
  before platform keys regardless of price.
- **2026-12-02 — Rejected keys:** an upstream 401/403 on an account key marks it `invalid`,
  writes an audit entry and notifies the owner; the request returns 403
  `provider_key_invalid`, and later requests fail fast until the key is replaced or re-tested.
  Customer-key auth failures and rate limits don't count against the provider's circuit
  breaker.
- **2026-12-02 — Notifications are logged** until a transactional email provider is chosen
  (Supabase only sends auth emails). `Notifier` is the seam to plug one in.
- **2026-12-02 — BYOK platform fee** = plan-specific basis points of the equivalent token value
  at our list price, rounded up (env `BYOK_FEE_BPS_FREE/PRO/TEAM`, default 0 — **founder
  decision** between this and a flat monthly plan, per PRODUCT.md). Computed per request and
  charged via the ledger since M4. Upstream cost for BYOK requests is 0.
- **2026-12-02 — `allowModelFallback`** is now an account setting the router honours (try an
  equivalent model from the requested model's alias group, after the requested model).

## Metering, credits & billing (M4)

- **2026-12-02 — Money model.** All amounts are integer micro-dollars (`BIGINT`), on the wire
  as strings. Balance = `SUM(ledger_entries.amount_micros)`; `ledger_entries` is append-only,
  enforced by a DB trigger (`nacre_ledger_append_only` raises on UPDATE/DELETE). Every row has
  a unique idempotency key: `usage:<requestId>`, `fee:<requestId>`, `topup:<checkoutSessionId>`,
  `refund:<chargeId>:<amountRefunded>`.
- **2026-12-02 — Prepaid with reservations.** Before calling a provider the gateway reserves
  the worst-case cost (max over candidate routes of prompt estimate + `max_tokens`, or the
  model's max output) in Redis with one Lua script (`bal:<acct>` cached balance, `holds:<acct>`
  hash; 15-minute hold TTL). If `balance − holds + creditLimit < reservation` the request gets
  **402 `insufficient_quota`** with a hint to lower `max_tokens` or add credits. After the
  call, one transaction writes the `UsageEvent` + ledger debit, then the hold is settled. The
  Redis balance is a cache reloaded from the ledger on miss; the ledger is the truth.
  Proven: 50 concurrent reservations against a balance for 10 admit exactly 10.
- **2026-12-02 — What is charged.** Platform keys: list price × tokens (cost recorded
  separately for margin). BYOK: the platform fee only. Failed attempts are recorded with no
  charge. A stream that ends badly after tokens were generated is charged for what was
  produced. Usage missing from the upstream → estimated (chars/3) and flagged
  `usageEstimated`. Usage is recorded **before** the client sees `[DONE]`, so a finished
  stream is always already accounted for.
- **2026-12-02 — Prompt caching.** Cached input tokens are charged at the full input rate
  (never below our cost); passing cache-read discounts through is a later pricing change.
  Claude cache *writes* (1.25×/2× input) can't occur: the Anthropic adapter never sends
  `cache_control`. Revisit if we add it.
- **2026-12-02 — BYOK monthly quota** per plan (`BYOK_MONTHLY_REQUESTS_FREE/PRO/TEAM`, Redis
  counter per UTC month, 0 = unlimited — **founder decision**, default 0). Over quota → 429
  `byok_quota_exceeded`; the slot is returned when the request fails without a provider call.
- **2026-12-02 — Stripe** (stripe-node 23.2.0, API `2026-11-18.endive`; docs fetched
  2026-12-02: [Checkout Sessions](https://docs.stripe.com/api/checkout/sessions/create.md),
  [fulfillment](https://docs.stripe.com/checkout/fulfillment.md),
  [webhooks](https://docs.stripe.com/webhooks.md),
  [signatures](https://docs.stripe.com/webhooks/signature.md)).
  Top-ups use Checkout in `payment` mode with inline `price_data` (amount chosen by the user
  within `TOPUP_MIN_CENTS`–`TOPUP_MAX_CENTS`, presets $10/$25/$100); plans use Checkout in
  `subscription` mode with Price ids from env (`STRIPE_PRICE_PRO/TEAM`) — **plan prices live in
  Stripe, never in code**. The Billing Portal handles card changes, invoices and cancellation.
  One Stripe Customer per account, created on first checkout.
- **2026-12-02 — Webhook handling.** Signature verified over the raw body
  (`stripe.webhooks.constructEvent`); 400 `invalid_signature` otherwise. Each event id is
  stored once (`stripe_events`) in the same transaction as its effects, and money effects are
  keyed by the underlying object, so duplicate deliveries, concurrent deliveries and two
  different events for one session credit exactly once. Checkout Sessions and Subscriptions
  are re-fetched from the API (current state beats event order). A session is fulfilled only
  when `payment_status` isn't `unpaid` (delayed methods complete via
  `checkout.session.async_payment_succeeded`). Subscription statuses `active`, `trialing`,
  `past_due` keep the paid plan; anything else → `free`. `charge.refunded` debits only the
  newly refunded delta of a top-up.
- **2026-12-02 — Stripe failures** on user actions return 502 `payment_provider_error`
  ("you haven't been charged") with the original error logged, never shown. Billing endpoints
  return 503 `billing_unavailable` until `STRIPE_SECRET_KEY` is set. SDK: 20 s timeout, 2
  retries (the SDK adds idempotency keys to retried POSTs).
- **2026-12-02 — Dashboard:** Billing page (balance, reserved, spend, top-up, plan, portal,
  transaction history) and live balance/spend on the overview. The dashboard is now
  responsive (sidebar becomes a drawer below 768 px).

## Developer dashboard (M5)

- **2026-12-02 — Playground runs on the dashboard session, not an API key.**
  `POST /api/playground/chat/completions` uses the same gateway handler as `/v1` (routing,
  reservations, billing, rate limits), authenticated by the Supabase session with 2FA
  enforced. People can try models before creating a key, and no key has to be pasted into
  the browser. Usage rows have `api_key_id = NULL` and show as "Playground" (migration
  `20261202120000_playground_usage`).
- **2026-12-02 — Provider names in the customer's own dashboard.** Usage "by provider", the
  request log and the catalogue name third-party API providers (they already appear in
  ledger descriptions, and BYOK users pick them by name). Compute-network miners (Phase 2,
  `kind = miner`) are shown only as "Nacre compute network" with the anonymised id, matching
  the `x-nacre-provider` header. Customers never see upstream costs or margins.
- **2026-12-02 — Usage analytics** are computed on request from `usage_events` (indexed by
  account + time): hourly buckets for 24h, UTC-day buckets for 7d/30d (`date_bin`), empty
  buckets filled, p50/p95 latency and median time to first token. Fine at current volume;
  pre-aggregate if it gets slow.
- **2026-12-02 — Fixed: CORS didn't allow `PUT`**, so saving a provider key from a browser
  failed the preflight (since M3c). Now covered by a test for every method the dashboard
  uses.
- **2026-12-02 — Fixed: streamed responses dropped queued headers** (CORS, rate-limit)
  because the stream writes raw headers after `reply.hijack()`. API clients were unaffected;
  browser streaming (the playground) was blocked. Queued headers are now carried over;
  regression-tested.
- **2026-12-02 — `STRIPE_API_BASE`** (dev/test only, refused when `NODE_ENV=production`)
  points the Stripe SDK at a local mock such as stripe-mock.
- **2026-12-02 — Acceptance walkthrough (BUILD_PLAN M5):** a scripted browser run against
  the full stack (mock Supabase auth, a fake Stripe that sends signed webhooks, mock
  upstream) signs up, signs in, pays $10 through Checkout, creates a key and makes a call
  with the official `openai` Node SDK, then sees it in the request log: 5.3 s automated,
  16 clicks and form fields. Real-world time is dominated by typing and the confirmation email.

## Hardening & launch (M6)

- **2026-12-02 — Admin console = role + 2FA.** `/api/admin/*` requires `users.role = admin`
  (granted only via `pnpm db:seed` with `SEED_ADMIN_EMAILS`) **and** an `aal2` session;
  admins without 2FA are refused (`admin_mfa_required`). Every write is audit-logged with the
  actor; platform keys are stored envelope-encrypted and only their last 4 characters are
  returned or logged.
- **2026-12-02 — Admin-entered money is exact.** Prices and costs are USD decimal strings
  ("0.28" per 1M tokens, ≤ 6 decimals) converted to integer micro-dollars without floats
  (`@nacre/shared` `parseUsdToMicros`/`microsToUsd`). Routes priced above the model's list
  price are flagged "below cost" in the console. Catalogue edits apply on the next request
  (the cache is invalidated).
- **2026-12-02 — Credit adjustments go through the ledger** (`type = adjustment`, idempotency
  key from the form, so a double submit credits once); the reason is shown on the
  customer's billing history. Suspending an account also drops its cached API-key lookups so
  keys stop working at once.
- **2026-12-02 — Observability is opt-in and privacy-first.** OpenTelemetry (sdk-node
  0.301.2; HTTP + undici instrumentation; OTLP) traces incoming requests and outgoing provider
  calls with URLs and status codes only; provider keys are always sent in headers, never
  URLs. Sentry (11.22.0) starts **without default integrations** (its AI-SDK integrations can
  capture prompts), with every `dataCollection` category off (Sentry 11 collects headers,
  bodies and user info by default), no breadcrumbs, no tracing, and a scrubber for keys,
  tokens and JWTs. `test/observability.test.ts` runs the real setup against fake collectors
  and asserts events arrive with no secret in them. `@fastify/otel` was not used (a span per
  route hook; needs Node ≥ 22.15). Web (Next.js) error reporting is deferred.
- **2026-12-02 — Backups:** Supabase managed backups/PITR (paid plan required for production)
  plus our own daily `pnpm db:backup` dumps off-site; restore drill passed (docs/BACKUPS.md).
  `NACRE_MASTER_KEY` must be backed up separately from the dumps.
- **2026-12-02 — Load test passed:** 50 streaming req/s, gateway p95 overhead **11.2 ms**
  (first byte 6.4 ms), 100% success, every request metered; 12.5 ms at 100 req/s
  (loadtest/README.md). k6 v1.8.3 built from source (`go install go.k6.io/k6@v1.8.3`)
  because GitHub downloads are blocked in this environment.
- **2026-12-02 — Status page:** linked only when `NEXT_PUBLIC_STATUS_URL` is set (no
  placeholder uptime claims, per DESIGN.md). Terms and privacy pages remain placeholders
  pending legal review.

## Pearl chain service (M7)

- **2026-12-03 — Own indexer on pearld RPC** (no Electrum-style server exists for Pearl).
  `chain_blocks` + `chain_txouts` hold **every** output on the best chain plus the mempool
  (null heights), not only registered addresses, so a wallet restored from its seed sees full
  history with no rescan. The chain is young, so this stays small; revisit (address-only
  indexing or `--addrindex`) if it grows. Reorgs: each pass walks back to the last block whose
  hash still matches the node and rolls back above it; each block is written in one
  transaction. Mempool state is rebuilt every pass (2 s), so evicted transactions disappear.
  ARCHITECTURE's `WatchedAddress` table is not needed with a full index.
- **2026-12-03 — Exact amounts from JSON.** pearld writes amounts as exact 8-decimal numbers
  (`node/rpc_amount.go`), but `JSON.parse` would turn them into floats. The RPC client
  parses with source-text access and keeps every number written with a fraction as text;
  `prlToGrains` converts it to BigInt grains. A test caught that deciding by value is wrong:
  `20999999999.99999999` parses to the float `21000000000` (looks like a safe integer).
  Requires Node ≥ 22 (`engines` raised; `.nvmrc` and CI already use 22).
- **2026-12-03 — `/wallet` API** (public, per-IP rate limit, no auth): `utxos`, `history`,
  `fee-estimate`, `broadcast`, `tip`. Addresses go in POST bodies (never URLs) and are never
  logged. Addresses are validated as bech32m witness v1/v2 with the configured network's HRP
  (`@scure/base` 2.4.0). UTXOs already spent by a pending transaction are not offered;
  coinbase outputs are `spendable` only after 100 confirmations (`CoinbaseMaturity`).
  Broadcast runs `testmempoolaccept` first so rejections come back with the node's reason.
  Its `maxfeerate` param is required by pearld (`node/btcjson/chainsvrcmds.go`); we pass `0`,
  which applies the node's default cap of 0.1 PRL/kvB (`node/rpcserver.go`) and so rejects
  absurd fees. Broadcast is **idempotent**: if the node already has the transaction (mempool,
  or a block with `--txindex`), a retry returns the same `txid` instead of an error, so a
  client retrying after a timeout is never told a sent payment failed.
  Fee estimates are grains/vB, never below the 1 grain/vB min relay fee.
- **2026-12-03 — Node connection:** RPC over TLS pinned to pearld's own `rpc.cert`
  (`PEARL_RPC_CERT`), or `--notls` on a private network only. At startup the API refuses to
  index if the node's chain differs from `PEARL_NETWORK`. Read-only RPCs retry with backoff;
  `sendrawtransaction` is never retried blindly.
- **2026-12-03 — Regtest verified with the real node:** pearld 1.6.1 built from the official
  source (commit `88b0d21`) with the user's approval. Regtest mines on CPU at about one block
  a minute (each block carries a ZK proof), so the real-node test
  (`test/regtest.live.test.ts`) is opt-in; CI uses an in-memory fake node with the same RPC
  shapes. The official oyster wallet, created from the BIP-39 test mnemonic
  `abandon … about`, gives `rprl1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqpdsa55`
  at `m/86'/1'/0'/0/0`: the same witness program as the published BIP-86 test vector for that
  path, so Pearl derivation is standard BIP-86 with only the HRP changed (input for M8).
- **2026-12-03 — Live broadcast test signs with `@scure`, not Oyster.** Oyster cannot sign
  without broadcasting: `signrawtransaction` returns "signing arbitrary transactions is not
  currently implemented" (`wallet/wallet/wallet.go` `SignTransaction` at `88b0d21`), and only
  `sendtoaddress`/`sendmany` sign. So the test derives the key from the public test mnemonic
  with `@scure/bip39` 2.4.0 + `@scure/bip32` 2.4.0, checks the address equals Oyster's, signs a
  BIP-341 key-path spend with `@scure/btc-signer` 2.4.1 (test-only devDependencies, pinned),
  and broadcasts through `/wallet/broadcast`. **Result: pearld accepted it** (mempool, then a
  block), and Oyster reports the payment to its fresh address to the grain. This answers
  WALLET VERIFY 4 in practice: Pearl's tx format and sighash are Bitcoin segwit v1, and
  `@scure/btc-signer` produces valid Pearl transactions. The live run also caught that
  `testmempoolaccept` needs its second param (see `/wallet` API above).
- **2026-12-03 — Regtest mining:** use `generate N`. `setgenerate true` idles with no peers
  (`node/mining/cpuminer/cpuminer.go`: waits while `ConnectedCount() == 0`). pearld also
  **deletes the regtest chain on every start** (`node/btcd.go`, "Removing regression test
  database"), so a restart means mining 101 blocks (~90 min on CPU) before coins are
  spendable again, and an `oyster` wallet must be recreated to match.

- **2026-12-03 — Live acceptance run (closes M7 and M8).** At regtest height 102 (first
  coinbase past maturity), `test/regtest.live.test.ts` passed against the real pearld:
  (1) the indexer stores every block and each stored hash equals `getblockhash` at that
  height; (2) wallet-core builds a payment from a real coinbase output found through
  `/wallet/utxos`, signs it, `/wallet/broadcast` puts it in pearld's mempool, a repeat
  broadcast returns the same txid, `/wallet` history shows it at 0 then 1+ confirmations,
  and the official oyster wallet reports the received amount to the grain.

## Wallet library (M8)

- **2026-12-03 — `packages/wallet-core`**: pure TypeScript, no network calls, no logging,
  browser- and React-Native-safe. Dependencies pinned exactly: `@scure/base` 2.4.0,
  `@scure/bip32` 2.4.0, `@scure/bip39` 2.4.0, `@scure/btc-signer` 2.4.1, `@noble/hashes`
  2.4.0. No hand-written cryptography: we only encode/decode bech32m and assemble scripts.
- **Official-wallet compatibility** (every point from `pearl@88b0d21`): new phrases are
  12 words; import accepts any valid English BIP-39 phrase; seed with an empty passphrase
  (`wallet/walletsetup.go`); BIP-86 `m/86'/coin'/account'/{0,1}/i`, Taproot key path for
  receive and change (`wallet/waddrmgr`); version-1 transactions signed with
  `SIGHASH_DEFAULT` (`wallet/wallet/txauthor/author.go`); change at a random output
  position (`wallet/wallet/createtx.go`). A phrase made in Nacre restores the same
  addresses in Pearl's own wallet and vice versa.
- **Addresses**: receive on Taproot (`prl1p…`) only; P2MR (`prl1z…`, witness v2) accepted as
  a destination. Spending P2MR coins is out of scope until Pearl's own wallet supports it
  (founder decision 2026-12-03). Validation names likely mistakes (Ethereum `0x…`, Bitcoin,
  Tron, Solana, other Pearl networks) without echoing the input. The API's `/wallet` routes
  now use the same `checkAddress` (the duplicate in `apps/api/src/chain/address.ts` is gone).
- **Transactions**: coins chosen largest-first in a stable order; sizes are exact (key-path
  Schnorr signatures are always 64 bytes), so `fee = vsize × rate` to the grain. Change
  below the dust threshold (333 grains) goes to the fee. Fee rate limited to 1–10,000
  grains/vB (the node's min relay fee and its 0.1 PRL/kvB `maxfeerate` cap). Transactions
  over the 400,000 WU standard weight are refused. "Send max" is `planSweep`.
- **Key handling**: `WalletAccount` keeps the account key in a true private field (`#node`),
  so it never appears in `JSON.stringify`, `Object.keys` or React state; `toJSON()` returns
  only network/account/path. Before signing, every input's script and every change output
  is re-derived from the wallet's own keys, so a wrong chain/index or a tampered plan
  cannot sign someone else's coin or send change away. Child private keys are wiped right
  after signing, also on error; `wipe()` erases the account key on lock.
- **Test vectors from Pearl's own code** (`packages/wallet-core/test/vectors/`):
  - `pearl-bip86.json`: 3 phrases (12 and 24 words) × 4 networks × receive/change at
    indices 0, 1, 2, 19, 1000, produced with Pearl's Go packages (`go-bip39`, `hdkeychain`,
    `txscript.ComputeTaprootKeyNoScript`, `btcutil.NewAddressTaproot`) by
    `tools/pearl-go/nacrevectors`.
  - `oyster-regtest.json`: addresses the running official wallet handed out (receive 0–2,
    change 0–1). Both match wallet-core exactly.
  - `signed-tx.json`: a two-input transaction paying a Taproot and a P2MR address with
    change, signed by wallet-core with fixed nonces and **verified by Pearl's consensus
    code** (`blockchain.CheckTransactionSanity` + script engine with `StandardVerifyFlags`,
    `tools/pearl-go/nacreverify`); flipping one signature byte makes it fail. CI checks that
    wallet-core reproduces it byte for byte.
- **Coverage**: 100% statements and branches (enforced), including a 5,000-case
  property test that amounts survive format → parse exactly.
- **2026-12-03 — `pnpm audit --prod` in CI** (WALLET.md). It found GHSA-7589-6fvf-x4pw
  (ReDoS) in `effect`, which only Prisma's config loader uses; patched with a pnpm override
  to 3.22.6.

## Web wallet (M9)

- **2026-12-03 — Where secrets live.** The phrase is encrypted with scrypt (N=2^17, r=8,
  p=1, random 16-byte salt) → AES-256-GCM (WebCrypto, random 12-byte IV, non-extractable
  key) and stored in IndexedDB (`nacre-wallet`). The additional authenticated data binds
  the record's version, network and KDF settings, so an edited record fails to decrypt.
  The unlocked `WalletAccount` lives in one module (`lib/wallet/session.ts`); React only
  reads its status. Passwords and phrases are read from uncontrolled inputs at submit
  time; the only React state holding a phrase is the create screen's word list, dropped
  once the vault is saved. Nothing secret goes to the API: browser tests check every
  request body.
- **Locking**: after 5 minutes without input (pointer, keys, wheel, touch), when you leave
  the wallet page, and on demand; locking wipes the key. Sending always asks for the
  password again (`confirmPassword`) and signs only after that.
- **Wallet API calls carry no login token** (`credentials: 'omit'`). The wallet is
  non-custodial and the server has no need to link addresses to a Nacre account.
- **Finding coins**: BIP-44-style gap limit of 20 per chain, using the new
  `POST /wallet/used-addresses` (which addresses have ever received coins), then utxos and
  history in batches of up to 200 addresses. A transaction touching two batches is
  merged.
- **Network**: a new wallet takes the network that `/wallet/tip` reports. A wallet made
  for another network than the server's is shown locked out of balances and payments.
- **Strict CSP on `/dashboard/wallet`** (`src/proxy.ts`, `lib/wallet/csp.ts`):
  `script-src 'self' 'nonce-…' 'strict-dynamic'`, `connect-src` limited to the API and
  Supabase, `object-src 'none'`, `frame-ancestors 'none'`, `no-store`. Deviation from
  WALLET.md's literal `script-src 'self'`: Next.js's bootstrap scripts are inline, so they
  carry a fresh per-request nonce (Next.js 16 CSP guide). Verified in a browser: every
  inline script has the nonce and there are no CSP errors. `style-src` allows inline
  styles (React/Radix style attributes; styles cannot run code). `next dev` adds
  `'unsafe-eval'` and websockets for hot reload only. The sidebar opens the wallet with a
  full page load so the CSP always applies.
- **Mistake-proofing** (WALLET.md rules 1–7, `lib/wallet/guards.ts`, one test block per
  rule): named wrong formats and wrong network (via `checkAddress`); the WPRL/Perle/Oyster
  Pearl warning on Receive and on foreign-chain addresses; a red poisoning warning when an
  address matches a saved, previously paid or own address on its first and last 4
  characters but differs in between; pasted addresses shown in full with the middle
  highlighted, also on the review screen; an extra confirmation above 25% of the balance
  or the user's own limit; an extra confirmation when the fee is over 10% of the amount;
  an orange banner on test networks.
- **Deferred**: an approximate USD value (no PRL price source yet; the UI says so). The
  miner payout-address shortcut was dropped in M10: the miner console links to the wallet
  instead, so the wallet page (strict CSP) doesn't gain dashboard API calls.
- **2026-12-03 — Real send from the browser (regtest).** The wallet UI, imported from the
  public test phrase, sent 2.5 PRL to `m/86'/1'/0'/0/1`; txid
  `e8a466e174dff5c45e2704c7c021d91356f177dc0e4676ec3c3cd4cf2b5a71e2`, fee 154 grains,
  change to `m/86'/1'/0'/1/1`. pearld mined it, and the official oyster wallet (made from the
  same test phrase in M8) lists it with `gettransaction` as a 2.5 PRL receive, 1
  confirmation. No phrase or password appeared in any request.
- **QR codes**: `@paulmillr/qr` 0.3.0 (pinned, same author as `@noble`/`@scure`), drawn
  as an SVG path.

## Miner onboarding (M10)

- **2026-12-03 — What a miner endpoint is (ARCH VERIFY 4, resolved).** One running Pearl
  vLLM miner: its `entrypoint.sh` starts `pearl-gateway` and then `exec vllm serve "$@"`,
  and the README runs it as `docker run … -p 8000:8000 … vllm_miner:latest
  pearl-ai/Llama-3.1-8B-Instruct-pearl --host 0.0.0.0 --port 8000`
  ([entrypoint.sh](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/miner/vllm-miner/entrypoint.sh),
  [README.md](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/miner/vllm-miner/README.md);
  `pyproject.toml` pins `vllm==0.20.2`). In vLLM v0.20.2: `GET /health`
  (`vllm/entrypoints/serve/instrumentator/health.py`), `GET /v1/models`
  (`openai/models/api_router.py`), `POST /v1/chat/completions`
  (`openai/chat_completion/api_router.py`), and `--api-key` (`openai/cli_args.py`), which
  makes `/v1/*` require `Authorization: Bearer <key>`.
- **Endpoint key.** Nacre generates a random key per endpoint (`nmk_` + 32 random bytes),
  stores it envelope-encrypted like a platform key (AES-256-GCM, last 4 shown), and shows it
  once with the launch command (Pearl's README command plus `--api-key`). Only Nacre can
  then use the GPU through that URL. Rotating the key pauses the endpoint until it passes
  onboarding again.
- **Network safety (SSRF).** Miner URLs are user input, so `modules/miners/net.ts` requires
  `https`, rejects credentials, query strings, `localhost` and private/reserved addresses
  (IPv4, IPv6, IPv4-mapped), checks **every** DNS answer at connect time (custom `lookup`,
  so a rebinding DNS can't swap in a private IP), follows no redirects, caps responses at
  256 KiB and enforces a deadline. `MINER_ALLOW_PRIVATE_URLS=true` lifts the address rules
  for development and tests; the API refuses to start with it in production.
- **Onboarding** (`checks.ts`), in order, stopping at the first failure: `/health` answers;
  `/v1/models` **without** the key is refused (401/403), so the server can't be used by
  anyone; `/v1/models` with the key lists exactly the declared model; then a known-answer
  suite of 5 short prompts (temperature 0, seed 0, 16 tokens) where at least 4 must be
  right and every response must name the declared model. Each run is stored as a
  `MinerCheck` row with per-step results (never the prompt outputs). 30 s cooldown per
  endpoint.
- **Which models miners may serve** is data, not code (CLAUDE.md rule 11): an admin sets a
  model's "Served by miners as" (`models.miner_model_name`) to the exact id the miner's
  `/v1/models` reports. Blank means miners can't serve it.
- **Health and spot checks** run in the API process every 30 s / 10 min
  (`MINER_HEALTH_INTERVAL_MS`, `MINER_SPOT_INTERVAL_MS`), one instance at a time through a
  Redis lock (`miner-checks:lock`), 8 endpoints in parallel. Health = `/v1/models` with the
  key (cheap); a spot check is one known-answer completion. Only failures and recoveries
  are stored, to keep the table small. `MINER_CHECKS=off` turns them off.
- **Trust score** (`trust.ts`): starts at 0.20 after onboarding, +0.02 per passed spot
  check, −0.20 per failed one, clamped to 0–1. **Paused** after 3 health failures in a row
  (back to active on recovery). **Suspended** on any model mismatch or 3 failed spot checks
  out of the last 10; only an admin can reinstate, and a reinstated endpoint must pass
  onboarding again. Thresholds are first guesses, to tune with real miners in M11.
- **2FA is required to be a miner** (miners will be paid): every write needs an `aal2`
  session (`miner_mfa_required`). `/api/me` now also returns the session's `aal` so the
  console can show the 2FA notice up front.
- **Not in this milestone:** miners get no traffic (the gateway catalogue loads only
  `platform` providers; tested) and no earnings; their routes carry cost 0 until M11 adds
  the earnings ledger. Payout address is validated with wallet-core's `checkAddress` for the
  server's network and every change is audited; the payout hold comes with M12.
- **Admin**: Miners page (list, suspend/reinstate with a reason, audited). Suspending a
  miner suspends all its endpoints.
- **Verified here:** API tests with a fake vLLM server playing honest, wrong-answer,
  swapped-model, down and redirecting miners (16 integration tests, plus 7 unit tests for the
  network guard and trust rules); a browser run of the console and admin pages against it
  (register with a mistyped then a valid payout address, add endpoint, key shown once and
  absent from every later response, onboarding passes 4/4 steps, suspend → reinstate →
  needs checks, rotate key).
- **Acceptance still open:** BUILD_PLAN's check (“a rented-GPU Pearl vLLM miner passes
  onboarding on testnet”) needs an H100-class GPU (the miner image targets sm90) running
  Pearl's vLLM miner, which this environment doesn't have. Founder: rent one, start the
  miner with the command the console shows, behind HTTPS, and press “Run checks”.

## Miner traffic & earnings (M11)

- **2026-12-03 — Share policy** (`packages/router`, `applyMinerPolicy`). When a model has
  both platform providers and onboarded miner endpoints, each request goes to the miner
  network with probability `MINER_SHARE_BPS` / 10 000 (default 1 000 = 10 %). If it does,
  one miner endpoint is picked at random weighted by trust score (floor 0.01) and tried
  first, after any BYOK route; platform providers stay behind it as failover. If it
  doesn't, miners are left out of that request. Models only miners serve go to miners every
  time (all of them, trust-weighted order). The router stays a pure function: the gateway
  passes the two random draws in, so tests can fix them.
- **Paid-plan traffic** only goes to endpoints with trust ≥ `MINER_PREMIUM_MIN_TRUST`
  (default 0.5); free-plan traffic may use any active, onboarded endpoint. If no endpoint
  qualifies for a miner-only model, the request fails with `no_provider_available` (503).
- **Which endpoints route:** `kind = miner` providers with `onboarded_at` set, status
  `active`, and an `active` miner. BYOK-only accounts never reach miners (`byok_required`).
  Fixed here: M10 created miner routes with `active = false`, so no onboarded endpoint was
  routable. Routes are now active from creation (status and onboarding are the gate), and
  migration `20261203120000_activate_miner_routes` fixes existing rows. A test now covers
  the real register → onboard → `/v1/chat/completions` path.
- **Network fee and earnings** (founder decision: 15 %). For a request a miner served, the
  developer pays the model's normal price; the miner earns `price − floor(price ×
  MINER_NETWORK_FEE_BPS / 10 000)` (default 1 500), so earning + fee is exactly the price,
  in integer micro-dollars. The earning is the usage event's `cost_micros`, and in the same
  transaction a `miner_earning` ledger row (`miner_id` set, `account_id` null, idempotency
  key `miner_earning:<requestId>`) is appended. Failed or failed-over attempts earn
  nothing. A database CHECK makes every ledger row belong to exactly one owner (account
  or miner); `miner_id` is a foreign key with `ON DELETE RESTRICT`.
- **Gateway → miner calls** use a guarded `fetch` (`modules/miners/fetch.ts`): undici 8.14.0
  with the same connect-time DNS guard as the health checks, IP-literal hosts checked
  directly, and redirects refused. undici 8 needs Node ≥ 22.19, so the root `engines` field
  now says so (CI already runs Node 22).
- **Catalogue and labels:** developers see miner endpoints as one provider, “Nacre compute
  network”, never individual miners or their URLs. A model served by miners counts as
  available without BYOK.
- **Miner dashboard:** `GET /api/miner/earnings` returns all-time and 30-day earnings (from
  the ledger), requests, errors, tokens, a 30-day daily series, and per-endpoint figures
  (from usage events). The console shows them with exact micro-dollar amounts.
- **Admin:** the overview adds “Served by miners · 24h” and “Miner earnings · 24h”; gross
  margin already subtracts miner earnings because they are usage cost. The Miners page
  shows each miner's total earnings.
- **Verified here:** router unit tests (8 new, coverage still 100 %); 8 API tests with two
  fake vLLM miners. In the main one, 600 requests at a 10 % share sent 31–89 to miners (the
  bound is ±4 σ of the expected 60), the high-trust miner got more than the low-trust one,
  and every miner-served usage event matched its ledger row exactly, per row and per miner,
  while developer debits equalled the prices charged. Also tested: miner-only model with
  streaming, paid-plan trust floor, failover without payment, idempotent metering, the DB
  check, the address/redirect guard, plus the real-flow test above. Dev server: 40 real requests through a registered,
  onboarded endpoint, all served, earnings shown in the console and admin pages.
- **Defaults to confirm:** share 10 %, fee 15 %, paid-plan trust floor 0.5. All three are env
  settings. **Deferred to M12:** paying earnings out in PRL, and what happens to unpaid
  earnings when a miner is suspended (they are recorded but nothing is paid yet).

## Payouts (M12)

- **2026-12-03 — Founder decisions.** Miners are paid in PRL. The admin types the PRL price
  (USD per PRL) when approving each batch, with no price feed. Minimum payout $10
  (`PAYOUT_MIN_MICROS`). A draft batch is prepared every Monday, 00:00 UTC. USDT payouts
  come later.
- **How a payout works.**
  1. The API's payout scheduler runs every 5 minutes behind the Redis lock `payouts:lock`.
     The first round after Monday 00:00 UTC prepares a **draft** batch (`prepareBatch`).
     Admins can also prepare one by hand.
  2. A draft holds one payout per `active` miner whose unpaid balance (the sum of their
     ledger rows) is at least the minimum, who has a payout address, and whose address has
     not changed in the last `PAYOUT_ADDRESS_HOLD_HOURS` (default 48). Only one batch can be
     open (draft, approved, signing or broadcast) at a time, enforced with a Postgres
     advisory lock.
  3. An admin reviews the draft on **Admin → Payouts**. First payouts (to a miner Nacre has
     never paid) are flagged. The admin can untick payouts, enters the PRL price, and
     approves. Every batch needs approval, which covers the plan's "admin approval for
     first payouts".
  4. On approval, each payout is converted to grains rounded down (`micros × 10^8 /
     price`). In the same transaction, each payout gets a `payout` ledger row for `−micros`
     (key `payout:<payoutId>`), so the money can't be paid twice. A payout is dropped,
     with the reason recorded, if the admin unticked it, the miner was suspended, the
     address changed, the balance fell below the amount, or it would be dust.
  5. The batch payload (a JSON text: id, network, approval time, expiry, price,
     payouts, total) is signed, byte for byte, with Ed25519 (`@noble/curves` 2.4.0) using
     `PAYOUT_BATCH_SIGNING_KEY`. Approval expires after `PAYOUT_BATCH_TTL_HOURS` (72).
  6. The **payout signer** (`apps/payout-signer`) polls `GET /internal/payouts/next`. That
     moves the batch to `signing`. The signer verifies the batch and builds and signs the
     transaction with wallet-core. It records the transaction in its journal *before*
     reporting it to `POST /internal/payouts/batches/:id/report`.
  7. The API checks that the transaction pays exactly the approved outputs (decoded with
     wallet-core's `decodeTransaction`). Any other output must be change to
     `PAYOUT_HOT_WALLET_ADDRESSES`, or, if that is unset, there may be at most one other
     output. The API then broadcasts. The batch is `confirmed` once the indexer sees the
     transaction `PAYOUT_CONFIRMATIONS` (6) blocks deep. If the transaction drops out of
     the index, it is re-broadcast.
- **Failure handling.** If the signer refuses a batch, or the node rejects the transaction,
  the batch fails. Each payout gets a `payout_reversal` row (key
  `payout_reversal:<payoutId>`) that gives the money back, and it goes out in the next
  batch. A network error while broadcasting leaves the batch in `signing`. The signer then
  re-sends the same journaled transaction, so a batch is never signed twice with different
  inputs. Reports are idempotent.
- **Signer security model.**
  - The signer holds the only copy of the hot-wallet mnemonic. It reads
    `SIGNER_MNEMONIC_FILE` (or `SIGNER_MNEMONIC`, deleted from the environment after
    reading) and keeps the key in memory only, never logged.
  - It needs no inbound connections: it only calls the API, with `PAYOUT_SIGNER_TOKEN`,
    which the API compares in constant time.
  - A stolen signer token alone can't move money. The signer only signs batches carrying
    a valid Ed25519 signature from the API's batch key, for its own network, not expired,
    with valid addresses, no dust, and matching totals.
  - Its own caps limit the damage from a stolen batch key:
    - `SIGNER_MAX_PAYOUT_PRL` (1 000)
    - `SIGNER_MAX_BATCH_PRL` (10 000)
    - `SIGNER_MAX_DAILY_PRL` (10 000, rolling 24 h, from its journal)
    - `SIGNER_MAX_FEE_RATE` (100 grains/vB)
  - The signer spends only from receive/0 and sends change to change/0 of the hot wallet's
    account 0, so the API can check change outputs.
  - Approval returns 503 `payouts_not_configured` until both the batch key and the signer
    token are set.
- **Audit trail.** Every step writes an audit row:
  - `payout.batch_prepared`
  - `payout.batch_approved` (with the price and exclusions)
  - `payout.batch_claimed`
  - `payout.batch_broadcast`
  - `payout.batch_confirmed`
  - `payout.batch_failed`
  - `payout.batch_cancelled`

  Steps the system takes write rows with no actor. The admin batch page shows the trail.
- **Address changes.** Changing a payout address sets `payout_address_changed_at`, and the
  48 h hold starts. The miner console shows when payouts resume. ARCHITECTURE also asks for
  an **email confirmation** of address changes. Deferred here (no email provider yet);
  built in M17, see "Product emails (M17)".
- **Suspended miners** keep their unpaid balance on the ledger but get no payouts until
  reinstated (the open question from M11).
- **Miner console:** unpaid earnings, next batch day, minimum, any hold, and payout history
  with PRL amount, price and txid (shown once broadcast).
- **Verified here (2026-12-03).**
  - **Automated tests.** 12 API integration tests with a fake node cover: prepare, approve,
    sign, broadcast, confirm; exclusions; holds; suspended miners; refusals; node
    rejection; an unreachable node, where the debits are kept and the batch finishes on the
    signer's retry; a duplicate report; and a refusal after a txid is stored (409).
    `broadcastTx` has unit tests, and the signer has 20.
  - **Real regtest chain** (`test/payouts.regtest.live.test.ts`). A batch for two miners
    ($25 and $40 at $2.50) was signed by the real signer over HTTP and broadcast to a real
    pearld. It was confirmed after 6 blocks. The chain paid exactly 10 and 16 PRL, both
    balances went to $0, and the audit trail was in order (tx `2f9e2196…8583`).
  - **Dev servers by hand.** Admin → Payouts: prepared a draft, entered $2.50, and approved.
    The real `payout-signer` process signed it from the hot wallet and the API broadcast it
    (tx `3b59b28d…0f04`, fee 154 grains). The node shows 12.000032 PRL to the miner and the
    change to the hot wallet's change/0. The scheduler confirmed it 6 blocks later. The
    admin page showed all five audit steps, and the miner console showed the confirmed
    payout with its txid and $0 unpaid. Re-running the signer signed nothing.

## Miner agent (M13)

- **2026-12-03 — Founder decisions.** (1) The installer runs Pearl's official `pearld` on
  the box ("local node, pool optional"): block rewards go to the miner's own address, and
  a pool URL is optional. (2) **Auto-update: always the latest images.** The founder chose
  this over admin-approved versions (my recommendation). The box pulls `:latest` for the
  agent, Pearl's miner and Pearl's node every 6 hours. A broken release reaches every box
  within about 7 hours, so a bad agent image is fixed by pushing a new tag, not by rolling
  boxes back. (3) Both connection types stay: the agent (recommended) and a miner's own
  HTTPS endpoint (M10). (4) The agent image goes to GHCR
  (`ghcr.io/<owner>/nacre-agent`), built only on `agent-v*` tags
  (`.github/workflows/agent-release.yml`; the tag must match `nacre_agent.__version__`).
- **How it connects.** An agent endpoint is a `providers` row with `kind=miner`,
  `connection=agent` and base URL `agent://<id>/v1`; it has no public address. The agent
  opens one outbound WebSocket to `GET /agent/v1/connect`, authenticated with an **agent
  token** (`nat_` + 32 random bytes, base64url). The token is shown once and stored as a
  SHA-256 hash plus an 8-character prefix, like API keys (rule 7). Requests to `agent://`
  URLs (gateway, onboarding, health and spot checks) go down that socket as `req` frames
  and come back as `res` / `data` (base64) / `end` frames, so streaming, cancellation and
  the M11 earnings path are unchanged. Protocol v1 is in
  `apps/api/src/modules/agents/protocol.ts`: hello/welcome, a heartbeat every 15 s (a
  socket is closed after 45 s of silence), frames up to 1 MiB, at most 32 requests in
  flight.
- **Security.**
  - Only `/health`, `/v1/models` and `/v1/chat/completions` (GET/POST) can be tunnelled,
    with only the `accept` and `content-type` headers. Both the API and the agent check this.
  - vLLM listens on 127.0.0.1 with a key that is generated on the box and never sent to
    Nacre. The agent adds it, and Nacre's endpoint key is never sent down the socket.
  - A rotated token or a suspension closes the socket within 60 s.
  - The installer passes the token to curl in a header file, not on the command line.
  - Secrets on the box (`/opt/nacre/agent.env`, `miner.env`, `pearld.conf`) are root-only
    (mode 600); `compose.yaml` holds none.
  - Nothing on the box listens on a public interface: pearld runs with `nolisten=1`
    (outbound peers only), RPC on 127.0.0.1.
- **Several API instances.** The instance holding an agent's socket records itself in Redis
  (`agent:at:<endpointId>`, 45 s, refreshed by heartbeats). Another instance relays requests
  to it over pub/sub (`agent:i:<instanceId>`), so any instance can serve any agent.
- **Onboarding** is automatic: once the agent reports vLLM healthy, the API runs the M10
  checks at most every 2 minutes (sharing the manual "Run checks" cooldown). For agent
  endpoints the "requests need your key" step is replaced by "only reachable through
  Nacre", since the GPU has no public port.
- **Verified here.** The API side has integration tests with a fake agent across two API
  instances sharing Redis. They cover local and relayed requests, streaming to the OpenAI
  SDK with earnings, cancel on client disconnect, agent disconnect mid-request, token
  rotation and replacement, the path allow-list, the config endpoint, the installer route
  and auto-onboarding. The Python agent has 38 tests (pytest; ruff and mypy strict); 18 of
  them run the real installer in dry-run mode against a fake Nacre and validate the
  generated `compose.yaml` with `docker compose config`. **Dev servers by hand:** in the
  miner console, *Add GPU → Nacre agent* showed the one-line command. The real Python agent
  (configured as the installer would, without Docker) connected to the dev API with that
  token and was auto-onboarded within a second, since the local vLLM stand-in was healthy.
  The endpoint went Active and served the check suite through the tunnel. *Rotate token*
  dropped the agent 60 s later, the agent backed off as refused, and the console showed
  "Agent offline". Neither the token nor the local vLLM key appeared in any API response
  after creation, in the agent's logs or on its status page. **Not verified here:** a real
  H100 (there is no GPU or Docker daemon in this environment). The acceptance test
  ("fresh Ubuntu + NVIDIA box joins in < 15 minutes") must be run by the founder; see
  `apps/agent/README.md`.
- **Sources for the installer.**
  - Docker Engine on Ubuntu: [docs](https://docs.docker.com/engine/install/ubuntu/), from
    docker/docs `content/manuals/engine/install/ubuntu.md` (commit 12deae4). Supported:
    Ubuntu 22.04, 24.04, 26.04, 26.10.
  - NVIDIA Container Toolkit:
    [docs](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html),
    from NVIDIA/cloud-native-docs `container-toolkit/install-guide.md` (commit 94bba7d). We
    install the latest toolkit (the guide pins a version), and add `--yes` to `gpg` so the
    installer can be re-run.
  - Compose GPU reservations: [docs](https://docs.docker.com/compose/how-tos/gpu-support/)
    (`driver: nvidia`, `count`, `capabilities` required).
  - vLLM reads its API key from `VLLM_API_KEY` when `--api-key` is not given
    (vllm-project/vllm `vllm/entrypoints/serve/middleware/register.py`, commit 1213b79), so
    the key stays off the command line.
- **Verified Pearl facts used by the installer** (pearl@88b0d21):
  - Pearl's images are `ghcr.io/pearl-research-labs/pearl/vllm-miner`
    ([miner_docker_release.yml](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/.github/workflows/miner_docker_release.yml), `:latest`
    when marked) and `…/pearl/pearld`
    ([blockchain_release.yml](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/.github/workflows/blockchain_release.yml)). Defaults are
    in `AGENT_MINER_IMAGE` / `AGENT_NODE_IMAGE`.
  - The miner image runs `pearl-gateway`, then `vllm serve "$@"`, so its arguments are the
    model and vLLM flags ([entrypoint.sh](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/miner/vllm-miner/entrypoint.sh)). The README's
    run line sets `MINER_NO_GATEWAY=0`, `HF_TOKEN`, `--shm-size 8g` and the Hugging Face
    cache volume ([README.md](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/miner/vllm-miner/README.md)).
  - Gateway settings ([config.py](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/miner/pearl-gateway/src/pearl_gateway/config.py)):
    `PEARLD_RPC_URL`, `PEARLD_RPC_USER`, `PEARLD_RPC_PASSWORD` and `PEARLD_MINING_ADDRESS`
    (required in solo mode). Setting `POOL_STRATUM_URL` switches to pool mode, which needs
    `POOL_ADDRESS` (or the mining address) and takes an optional `POOL_WORKER`. In pool mode
    the gateway does not use pearld
    ([pearl_gateway.py](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/miner/pearl-gateway/src/pearl_gateway/pearl_gateway.py)), so the
    installer leaves the node out. Stratum URLs are `stratum+tcp`, `+ssl` or `+tls`
    ([comm/stratum.py](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/miner/pearl-gateway/src/pearl_gateway/comm/stratum.py)). The
    miner RPC listens on localhost:8337 by default.
  - pearld options ([node/config.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/config.go),
    [sample-pearld.conf](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/sample-pearld.conf)): `configfile`, `rpcuser`,
    `rpcpass`, `rpclisten`, `notls`, `miningaddr`, `nolisten`, `testnet`, `testnet2`,
    `regtest`. The config file is INI with `[Application Options]`. The image's entrypoint
    is `pearld` with volume `/root/.pearld` ([node/Dockerfile](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/Dockerfile)).
  - The miner kernels are built for sm_90a only
    ([pearl-gemm/setup.py](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/miner/pearl-gemm/setup.py)), so the installer requires
    compute capability 9.0 (`NACRE_SKIP_GPU_CHECK=1` overrides).
- **Rewards address.** The node mines to (or the pool pays) the miner's Nacre payout
  address unless `NACRE_REWARD_ADDRESS` is passed. Pearl's gateway needs a Taproot address
  (M10 verified payout addresses are). Nacre earnings stay separate (M11/M12 ledger).

## Mobile wallet (M14)

- **2026-12-04 — Founder decisions.** (1) Shared code goes in a new package,
  `packages/wallet-app`, used by both the web and the mobile wallet: the vault format, the
  wallet session (lock, auto-lock, sign), the mistake-proofing guards, the `/wallet` API
  client, the coin scan and the send helpers. (2) Unlock: **password + biometrics**. The
  password-encrypted vault is the same format as the web's; Face ID / Touch ID /
  fingerprint unlocks a key kept behind biometrics, and the password always still works.
  (3) Scope: **wallet only** (create/import, receive, send, history, address book,
  settings); no Nacre account login in the app.
- **One vault implementation for web and mobile.** React Native has no WebCrypto, so the
  vault now uses `@noble/ciphers` AES-256-GCM (2.4.0) with `@noble/hashes` scrypt, both
  pinned (rule 3). Records are unchanged (version 1, same AAD), and a test encrypts with
  the M9 WebCrypto code and opens with the new code, and the other way round, so existing
  web vaults keep opening. Checked in a browser too: import, wrong password, unlock, the
  Ethereum-address warning and the own-address note all work, and the stored record holds
  no phrase. The phrase buffer and derived keys are zeroed after use.
- **Biometric unlock design** (`apps/mobile/src/lib/biometric.ts`). The 32-byte key that
  the password derives (`deriveVaultKey`) is stored in expo-secure-store with
  `requireAuthentication: true` and `WHEN_PASSCODE_SET_THIS_DEVICE_ONLY`; unlocking reads it
  (system prompt) and opens the vault with it (`openVaultWithKey`). Verified in
  expo-secure-store **58.0.3** (the version pinned; Expo's main branch already has a newer
  string-valued `requireAuthentication`, which 58.0.3 does not):
  - `build/SecureStore.d.ts`: iOS uses Keychain access control `biometryCurrentSet`; Android
    requires user authentication for the Keystore key; iOS prompts only on read or update,
    Android on every operation; keys are invalidated when biometrics change, and an
    invalidated item reads as `null`; a cancelled or failed prompt rejects.
  - `android/.../SecureStoreModule.kt`: `KeyPermanentlyInvalidatedException` → returns null.
  - `ios/SecureStoreModule.swift`: storing an authenticated item throws without
    `NSFaceIDUsageDescription` (set by the config plugin's `faceIDPermission` in
    `app.json`); `deleteItemAsync` removes all variants of an item;
    `canUseBiometricAuthentication()` checks that biometrics are enrolled (iOS
    `canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics)`, Android
    `assertBiometricsSupport`), so `expo-local-authentication` is not needed.
  When the key reads as `null` or no longer opens the vault, the app turns biometric
  unlock off and asks for the password. Biometrics are opt-in (a checkbox, on by default
  when available, when the wallet is created; or later in Settings with the password).
  Sending asks for biometrics or the password again before signing, like the web.
- **Where things live on the phone.** The encrypted vault: secure store,
  `WHEN_UNLOCKED_THIS_DEVICE_ONLY` (never restored onto another device). Settings
  (address book, send limit, recent recipients): a JSON file in the app's documents folder
  (`expo-file-system` 58.0.16), because some iOS versions reject secure-store values over
  ~2 KB (SecureStore docs) and the address book can grow past that; the vault record is
  about 400 bytes. Android backups are off (`android.allowBackup: false`).
- **Locking**: the shared 5-minute idle lock (any touch counts as activity), plus a lock
  when the app has been in the background for more than 60 seconds; short switches (to
  copy an address) keep it unlocked. Screenshots and screen recording are blocked while a
  recovery phrase is shown or typed (`expo-screen-capture`, Android FLAG_SECURE), and on
  iOS the app is blurred in the app switcher.
- **Runtime.** `crypto.getRandomValues` comes from `expo-crypto` (the OS secure random
  source); TextEncoder/TextDecoder come from the engine (Hermes), which Expo's own native
  runtime relies on (`expo@58.1.1 src/winter/TextDecoderStream.ts`). If any of the three
  is missing the app stops at startup instead of making weak keys
  (`src/lib/runtime.ts`).
- **Versions** are Expo SDK 58's (`expo@58.1.1` `bundledNativeModules.json`), pinned
  exactly: react 19.3.0, react-native 0.88.1, expo-secure-store 58.0.3, expo-crypto
  58.0.9, expo-file-system 58.0.16, expo-screen-capture 58.0.6, expo-clipboard 58.0.4,
  expo-constants 58.0.16, expo-status-bar 58.0.5, react-native-safe-area-context 5.11.1,
  react-native-svg 15.16.0. `expo install --check` could not run here (its API host is
  blocked); the same list was compared locally.
- **Simple navigation.** No expo-router: one tab bar and a status switch (onboarding,
  unlock, wallet) in `App.tsx`. Fewer native modules, and no deep links into a wallet.
- **QR codes**: `qr` 0.7.2, the renamed `@paulmillr/qr` (npm marks the old name deprecated
  "for security updates"). The web still uses `@paulmillr/qr` 0.3.0; switching it is a
  one-line change left for approval.
- **Dependency audit**: Expo's build tooling (`@expo/fingerprint`) pulled in `minimatch`
  10.x with two moderate advisories (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4). Overridden
  to 11.0.10, which keeps the CommonJS API it uses; `pnpm audit --prod` is clean.
- **Testing.** Unit tests (Vitest) cover the shared package (41 tests: vault including
  WebCrypto compatibility, session, API client, guards, scan, send helpers) and the
  mobile logic (storage, biometric key, background lock, runtime checks, password rules,
  QR). CI also bundles the app for Android and iOS with Metro to Hermes bytecode
  (`pnpm --filter @nacre/mobile bundle:check`). **Not yet run on a phone**: no device or
  simulator is available here, so Face ID / fingerprint prompts, secure-store behaviour
  and scrypt speed on Hermes need a check on real iOS and Android devices (see SETUP §12).
- **Open**: the iOS bundle identifier and Android package name (needed for store builds)
  are not set; they depend on the domain Nacre will publish under.

## Product emails (M17)

- **2026-12-04 — Resend for product emails.** The API sends its own emails through Resend's
  HTTP API (`POST https://api.resend.com/emails`, Bearer key, required `User-Agent`,
  `Idempotency-Key` honoured for 24 h; sources:
  [send email](https://resend.com/docs/api-reference/emails/send-email),
  [idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys),
  [errors](https://resend.com/docs/api-reference/errors)). Same provider and sender domain
  as Supabase's auth mail (no-reply@ericacfo.com). `RESEND_API_KEY` is optional: without it
  emails are only logged, as before. Timeout 10 s, 3 attempts with backoff on 429
  `rate_limit_exceeded`, 5xx and network errors, always with the same idempotency key so a
  retry cannot send twice. Quota and validation errors are not retried. The key never
  appears in logs or errors.
- **Payout address change email.** Every change (set, replace or remove) emails the
  miner's sign-in address with the old and new address, the change time and when payouts
  to the new address resume (`PAYOUT_ADDRESS_HOLD_HOURS`), and what to do if it wasn't them.
  This is a notification, not a click-to-confirm link: the 48 h hold is what stops a
  hijacked session from redirecting a payout, and the email makes sure the owner learns of
  the change inside that window. Sending never blocks or fails the request.
- **Rejected BYOK key email** (ARCHITECTURE "email the user") now goes out the same way;
  it shows only the key's last 4 characters.

## Conversions (M15) — blocked

- **2026-12-04 — No official Pearl bridge exists.** Searched the official repository
  [pearl-research-labs/pearl](https://github.com/pearl-research-labs/pearl/tree/81327bd264529c8482991980bb15ed74808f067e)
  at commit `81327bd264529c8482991980bb15ed74808f067e` (2026-12-03) for "bridge", "wrapped",
  "WPRL", "ERC-20", "Ethereum", "USDT" and "exchange". There is no bridge, wrapped token,
  Ethereum contract or exchange integration; every "bridge" match is the desktop wallet's
  Electron IPC (`apps/apps/pearl-desktop-wallet/src/types/app-bridge`). WALLET.md already
  treats WPRL on Ethereum as **not native Pearl** (mistake-proofing rule 2). So M15 has no
  official bridge to integrate, and none may be assumed (CLAUDE.md rule 1).
- **Blocked on founder decisions:** which licensed third-party provider performs the
  conversion (and whether it supports PRL at all), the outcome of the legal review and the
  countries it covers, the conversion pairs, and Nacre's fee. Nothing is built until then.

## GPU marketplace (M18)

- **2026-12-03 — Founder answers** to the proposal's questions: 5 % commission on the rental
  price (plus 10 % of mined PRL), listing fee in ETH, recurring and refundable, pool rewards
  paid directly in the block reward, owners choose PRL or USD earnings, non-mining GPUs may
  serve inference. Details: `docs/proposals/GPU_MARKETPLACE.md`.
- **2026-12-04 — Approved and scoped** (founder, follow-up answers): build it now as M18
  (listings and pricing), M19 (listing fee) and M20 (Nacre mining pool).
  - Listing fee: **5 USD a month, paid in ETH** at the rate on the day; refunded in full if
    the listing never goes live, **pro rata** if the owner delists early (M19).
  - Fees: **both apply** — the 5 % marketplace commission and the 15 % network fee.
  - Earnings: **PRL only at first** (the M12 payouts); USD payouts later, once a provider is
    chosen.
  - GPUs that can't mine (non-H100/H200) may be listed for inference only (answer 5, as
    read in the proposal).
- **A listing is a miner endpoint with the owner's price** (`listings` table, one per
  endpoint, since one vLLM server serves one model). Prices are integer micro-dollars per
  1M tokens and **may not exceed the model's list price**, so developers never pay more
  than the catalogue says and the balance hold (taken at list price) always covers the
  charge. Price changes and delisting are audited (`listing.created|updated|delisted`).
- **Miner endpoints route only while listed.** Without this, listing would be pointless:
  an unlisted miner would earn 85 % of list price while a listed one earns 80 % of a lower
  price. So the M11 path now requires a listing; a listing at list price behaves like M11
  did, apart from the commission.
- **What the developer pays** for a request a listing served: the listing's price for the
  tokens used (capped at the list-price value). **What the owner earns:** that price minus
  `floor(price × (MINER_NETWORK_FEE_BPS + MARKETPLACE_COMMISSION_BPS) / 10 000)` — 80 % by
  default. Read "both apply" as two deductions from the owner's price, which keeps the
  developer's price equal to the listing price. Earning + fees is exactly the price, in
  integer micro-dollars; the existing `miner_earning` ledger row and reconciliation are
  unchanged. Env sanity check: the two fees together may not exceed 100 %.
- **Price-aware routing** (`packages/router` `pickWeighted`): among eligible miners the pick
  is weighted by trust × (dearest price ÷ own price), so at equal trust a listing at half
  the price gets twice the requests. The catalogue puts the listing price on the miner
  route, so the router's normal price score sees it too. The share policy (10 %), the
  paid-plan trust floor and failover are unchanged.
- **Public marketplace** (`GET /api/marketplace`, page `/marketplace`): live listings with
  model, GPU (as the agent reported it; "Not reported" for URL endpoints), price next to
  the list price, trust and 30-day requests. It never shows endpoint URLs, keys, tokens,
  owner names or ids; developers keep seeing miners as one provider in the API. Cached
  30 s. Developers don't pick a listing: the API routes as before.
- **Miner console:** each endpoint has a Marketplace panel to list, reprice or delist, with
  the cap and what the owner keeps after fees.

## Listing fee (M19)

- **2026-12-04 — Robinhood Chain facts** (official docs only):
  [connecting](https://docs.robinhood.com/chain/connecting) — Arbitrum Nitro layer 2, ETH is
  the gas token, chain id **4663** (testnet 46630), public RPC
  `https://rpc.mainnet.chain.robinhood.com` ("rate-limited and not recommended for production
  use"; Alchemy is the recommended provider), explorer `robinhoodchain.blockscout.com`;
  [transaction finality](https://docs.robinhood.com/chain/transaction-finality) — soft
  confirmation is sub-second but reorderable by the sequencer until posted, posting to
  Ethereum takes minutes, Ethereum finality ~13 minutes after posting, and high-value actions
  should wait for posting or finality. The docs give no confirmation count, so a payment
  **settles by age**: its block must be `LISTING_FEE_MIN_AGE_SECONDS` old (default 1 200 s),
  and the transaction, receipt and block hash are read again at that point. The docs also say
  transactions involving sanctioned addresses are excluded by the sequencer.
- **ETH/USD rate:** Coinbase's keyless spot price
  ([docs](https://docs.cdp.coinbase.com/coinbase-app/track-apis/prices), `data.amount`), with
  Kraken's public ticker as fallback
  ([docs](https://docs.kraken.com/api/docs/rest-api/get-ticker-information), last trade
  `c[0]`). Read once per quote; never stored as a float (micro-dollars per ETH).
- **Flow.** The owner of a listed, onboarded endpoint asks for a quote: `LISTING_FEE_USD_MICROS`
  (5 USD) converted at the current rate, rounded **up** to the wei, valid
  `LISTING_FEE_QUOTE_MINUTES` (30). They send at least that much ETH from their own wallet to
  `LISTING_FEE_ADDRESS` on Robinhood Chain and paste the transaction hash. The API checks the
  chain id, recipient, amount, success, and that the block falls inside the quote window (so
  an older payment by someone else can't be claimed). A wrong payment is rejected for good and
  uses up the quote; an unknown hash isn't stored, so the owner can retry. Each transaction
  hash and each quote can be used once (unique indexes). A young payment is `pending`; the fee
  scheduler (every minute, one instance via a Redis lock) settles it once old enough.
- **Periods.** A settled payment buys `LISTING_FEE_PERIOD_DAYS` (30) starting when the paid
  time runs out, or now. `listings.paid_through` holds the end; with the fee on, the
  catalogue and the public marketplace only include listings whose paid time hasn't run out
  (catalogue cache: up to 15 s late). Settling locks the listing row, so two payments can't
  buy the same period. Owners get a reminder email 3 days before the paid time ends.
- **Refunds** (founder: full if never live, pro rata on early delisting). If the listing
  can't go live when a payment settles (delisted, endpoint suspended or not onboarded, miner
  suspended), the **whole** amount is owed back. Delisting refunds the unused share of every
  paid period, rounded down to the wei, and ends the paid time. Refunds go to the address that
  paid. **A suspension for failing checks refunds nothing** (not a founder decision yet:
  confirm). The fee wallet's keys never touch the server: admins send each refund by hand
  from the offline wallet and paste the hash; the API checks it pays the owner's address at
  least the amount owed before marking it sent (`/dashboard/admin/listing-fees`).
- **Money rules.** Wei amounts are `NUMERIC(78,0)`; USD amounts integer micro-dollars;
  rate integer micro-dollars per ETH. Quotes, payments and refunds are their own tables, not
  ledger rows: no customer USD balance changes, and the unique transaction hash is the
  idempotency key.
- **Off by default.** Without `LISTING_FEE_ADDRESS` nothing changes from M18. With it, every
  listing needs a paid period to route, including listings made before the fee was turned on.

## Nacre mining pool (M20) — research, 2026-12-05

Verified from Pearl's source at commit
[81327bd](https://github.com/pearl-research-labs/pearl/tree/81327bd264529c8482991980bb15ed74808f067e).
Nothing is built yet: the facts below decide which language and service the pool needs.

- **Pearl Stratum v1, as the official client speaks it**
  ([pool_stratum_client.py](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/miner/pearl-gateway/src/pearl_gateway/pool_stratum_client.py),
  [comm/stratum.py](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/miner/pearl-gateway/src/pearl_gateway/comm/stratum.py),
  [comm/dataclasses.py](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/miner/pearl-gateway/src/pearl_gateway/comm/dataclasses.py)):
  newline-delimited JSON-RPC over TCP (`stratum+tcp`, default port 3333) or TLS
  (`stratum+ssl`); lines up to 512 KB.
  - `mining.subscribe ["pearl-gateway/1.0"]` → `[subscriptions, extranonce1_hex, extranonce2_size]`
    (size 0–32; 0 = none).
  - `mining.authorize [user, password]` → `true`. User is `<payout address>.<worker>`;
    the start difficulty rides in the password as `d=N` (e.g. `x;d=128`).
  - `mining.set_difficulty [bits]`: **compact target bits** (an integer), not Bitcoin's
    float difficulty.
  - `mining.notify [job_id, prev_hash, coinb1, coinb2, merkle_branch[], version, bits,
    ntime, clean_jobs, cert_version]`: version/bits/ntime are 4-byte big-endian hex;
    branch hashes are display order; coinbase = coinb1 + extranonce1 + extranonce2 + coinb2,
    witness-free, so its double-SHA256 is the txid.
  - `mining.submit [user, job_id, (extranonce2_hex), ntime_hex, zkcert_hex]` → `true`.
    The share is a full **ZK certificate** (~80 KB hex), proved on the miner's box.
- **Block wire format**: `ZK_CERTIFICATE | HEADER (incomplete header + 32-byte proof
  commitment) | varint tx count | txs`
  ([pearl_block.py](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/miner/pearl-gateway/src/pearl_gateway/blockchain_utils/pearl_block.py),
  [zk_certificate.py](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/miner/pearl-gateway/src/pearl_gateway/blockchain_utils/zk_certificate.py)).
  Proof commitment = double-SHA256(cert_version u32 LE ‖ public_data).
- **Checking a share needs a verifier that takes the pool's share target.** The share is
  proved against the network header, so it fails the normal block check unless it is also a
  block (`submission_service.py`, PoolSubmissionService comment).
  - Python (`py-pearl-mining`): `verify_proof_for_cert_version(cert_version, header, proof)`
    has **no target override**
    ([cert_version.rs#L68](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/py-pearl-mining/src/cert_version.rs#L68));
    only the plain-proof check has `nbits_override`, and a pool never sees plain proofs.
  - Go (pearld's own package): `zkpow.VerifyZKProofFFI(header, cert, nbitsOverride)`,
    documented as "A pool passes its share target"
    ([node/zkpow/verify.go#L137](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/node/zkpow/verify.go#L137)),
    backed by the Rust FFI `verify_zk_proof_v2_with_nbits` / `_v3_with_nbits`.
  - So the pool server should be **Go**, importing pearld's `wire` and `zkpow` packages
    (cgo + Pearl's Rust zk-pow library), not TypeScript or Python.
- **Also needed:** a mainnet `pearld` that Nacre runs (for `getblocktemplate` /
  `submitblock`; production has none today) and a public TCP port for miners.

## Nacre mining pool (M20) — design, 2026-12-05

- **Go service, approved by the founder 2026-12-05** (`apps/pool`). It imports pearld's
  own `wire`, `blockchain`, `chaincfg`, `txscript` and `zkpow` packages at commit 81327bd
  (go.mod pseudo-version `v1.5.9-0.20261203164547-81327bd26452`). The real verifier needs
  the `zkpow` build tag and Pearl's Rust library; the Dockerfile builds both. Without the
  tag, pearld's stub refuses every proof, so the binary refuses to start (`share.Real`).
- **Payouts in the coinbase (PPLNS by work).** The window is the most recent shares worth
  `POOL_WINDOW_FACTOR` (8) × the network block's work (`blockchain.CalcWork`); each share
  counts `CalcWork(shareBits)`. The split is integer (big.Int): 10 % fee
  (`POOL_FEE_BPS`), miners pro rata; amounts below `POOL_MIN_PAYOUT_GRAINS` are dropped
  and redistributed, at most `POOL_MAX_OUTPUTS` miners get outputs, and rounding
  remainders go to the fee. The pool holds no keys and no balances.
- **Bootstrap.** While the window is empty (a new pool), each connection's job pays its own
  miner the 90 % and the fee address 10 %, so the first block is paid fairly.
- **Difficulty.** `mining.set_difficulty` carries compact bits. Difficulty 1 = the
  network's PowLimit; difficulty N = PowLimit / N. Vardiff aims for one share per
  `POOL_SHARE_SECONDS` (180 s), changes by at most 4× and ignores ratios within 0.8–1.25,
  never easier than PowLimit or harder than the network target. A `d=N` in the authorize
  password sets the starting difficulty.
- **Certificate versions.** Only V2 and V3 are mined (mainnet requires V3 since the
  SaltedSeed fork); on a template that needs another version the pool pauses work instead
  of guessing.
- **Coinbase.** scriptSig = height push, 8-byte extranonce push (4 + 4), the template's
  `coinbaseaux.flags`, and a tag push (`/ericacfo/`); push-only and at most 75 bytes,
  because the gateway parses it. Outputs: miners, fee, then the witness commitment from
  `default_witness_commitment`; the block's coinbase carries the 32-byte zero witness.
- **Jobs.** Pearl's gateway drops in-flight proofs whenever it gets a new job id, so the
  pool sends a new job only when the tip changes or the job is older than
  `POOL_JOB_REFRESH_SECONDS` (600), never for mempool churn.
- **Maturity.** Blocks are `accepted` after `submitblock`; every minute the pool marks them
  `orphaned` if the chain has another hash at that height, or `mature` after
  CoinbaseMaturity (100) confirmations. The API shows mature and maturing totals.
- **Workers.** User is `<Pearl address>.<worker>`; worker names follow the agent installer
  (`[A-Za-z0-9._-]{1,64}`, split at the first dot), default `default`.
- **Not verified yet:** real proofs from live miners against our verifier, and the Docker
  build of the zk-pow library (no local Go/Rust toolchain; CI runs the Go tests with the
  stub). Check both on testnet before announcing the pool.

## Wallet quantum exposure — 2026-12-05 (founder chose option 1)

Founder asked that the wallet be secure against quantum attacks. Verified at Pearl commit
`81327bd264529c8482991980bb15ed74808f067e`:

- **P2MR is live in consensus.** Witness v2, 32-byte program = Merkle root, script-path only;
  a key-path spend is rejected (`ErrMerkleRootNoKeyPathSpend`). Control block is 1 byte
  (leaf version, parity bit must be 1) plus 32-byte proof nodes; leaf and branch hashing are
  shared with Taproot
  ([node/txscript/engine.go](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/node/txscript/engine.go) `verifyMerkleRootSpend`,
  [node/txscript/taproot.go](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/node/txscript/taproot.go) `ParseMerkleRootControlBlock`).
- **Sighash.** `sighash.go` has no P2MR-specific branch: leaf spends use the BIP-341/342
  tapscript message (ext flag 1, tapleaf hash)
  ([node/txscript/sighash.go](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/node/txscript/sighash.go)).
- **XMSS.** `OP_CHECKXMSSSIG` (0xde), tapscript only, XMSS_SHAKE256 (64-byte public key,
  2340-byte signature pushed as 5 × 468 bytes), verifies the tapscript sighash
  ([node/txscript/opcode.go](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/node/txscript/opcode.go) `opcodeCheckXmssSig`). Pearl's `xmss/` wraps the
  XMSS reference C code (`xmss/external`), with Go `Keygen`, `Sign(msgUID, …)`, `Verify`;
  signing twice with one `msgUID` lets anyone forge
  ([xmss/xmss.go](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/xmss/xmss.go)). No audited JavaScript XMSS exists (`@noble/post-quantum`
  has ML-DSA, SLH-DSA and ML-KEM, which Pearl does not accept).
- Pearl's own wallets (oyster, desktop) use BIP-86 Taproot only; neither signs P2MR or XMSS.

**What this means for Nacre's wallet today:** it receives on BIP-86 Taproot. A Taproot
address *is* a public key, so every funded address is open to a future quantum computer
running Shor's algorithm, whether or not it has spent. That is the same exposure as Pearl's
official wallet. Keys and seeds never leave the device; that is unaffected.

**Options put to the founder:**
1. *P2MR with a Schnorr leaf* (audited libraries only). The public key stays hidden behind a
   hash until the coin is spent, so coins at rest are protected; the remaining gap is the
   minutes a spend sits in the mempool. Costs: these coins do not show up if the phrase is
   restored in Pearl's own wallet; own witness/sighash assembly needs test vectors and the
   M16 audit; reverses the 2026-12-03 "receive on Taproot only" decision.
2. *P2MR with an XMSS leaf* (full post-quantum). Needs an XMSS signer in the browser and
   on the phone: not available as an audited library (CLAUDE.md rule 3), and XMSS keys allow
   only 32 signatures with strict one-time state — dangerous when the same phrase is used
   on web and mobile.
3. *Stay on Taproot*, disclose the risk, and move to Pearl's post-quantum path when Pearl
   ships it in its own wallet.

**Decision (founder, 2026-12-05): option 1, P2MR with a Schnorr leaf.** This replaces the
2026-12-03 "receive on Taproot only" rule. What was built:

- **Keys.** P2MR keys come from `m/360'/coin'/account'/chain/index` (Nacre's own purpose,
  named after BIP-360; Pearl's wallet has no P2MR scope). A separate branch means a P2MR key
  is never also shown as a Taproot address. The same phrase still derives the BIP-86 Taproot
  addresses, so phrases from Pearl's wallet and older Nacre coins keep working.
- **Output.** One tapscript leaf `<x-only key> OP_CHECKSIG` (version 0xc0); the address is
  `OP_2 <TapLeaf hash>`. Spends carry `[Schnorr sig, leaf, 0xc1]` and sign the BIP-342
  sighash with SIGHASH_DEFAULT. Only `@scure/btc-signer` (`tapLeafHash`,
  `preimageWitnessV1`, `signSchnorr`) and `@noble` do hashing and signing
  (`packages/wallet-core/src/p2mr.ts`).
- **Wallet.** New receive and change addresses are P2MR. Scanning covers four chains (P2MR
  and Taproot, receive and change). Coins on Taproot addresses get a "Move to
  quantum-resistant addresses" action (one sweep to the next P2MR change address) on web and
  mobile. Receive offers a Taproot address on request, with a warning, for senders that can't
  pay `prl1z…`.
- **Verified.** `test/vectors/signed-p2mr-tx.json` (one Taproot + two P2MR inputs) is
  reproduced byte for byte by wallet-core, and in CI `apps/pool/internal/walletcheck` runs
  it and the older Taproot vector through Pearl's own `CheckTransactionSanity` and script
  engine (pearl@81327bd). Tampering with a P2MR signature, leaf or control-block parity, or
  trying a key-path spend, makes Pearl reject it.
- **Limits.** While a spend waits in the mempool its public key is visible (minutes). Full
  protection needs an XMSS leaf (option 2), still blocked on an audited library. Pearl's own
  wallet does not show P2MR coins. The payout hot wallet (`apps/payout-signer`) still uses
  Taproot; it holds float, not user savings, and can move later. The M16 audit must cover
  `p2mr.ts` and the mixed-input signer.

## Production Pearl node on Railway Hobby: pruned (2026-12-05)

Founder decision: stay on Railway Hobby (volumes up to 5 GB) rather than Pro, and not run
the node on a separate server for now.

- **Chain size, measured** with the community explorer's public API (data from its own
  full node): mainnet height 152,788; blocks about 60 KB at heights 1,000 / 40,000 /
  80,000 / 120,000, 88–138 KB recently (`https://lordofpearls.xyz/api/public`,
  `https://lordofpearls.xyz/api/block?id=<height>`). About 9 GB in all, growing about
  30 MB a day at the 174 s average block time. A full node does not fit in 5 GB.
- **Pruning is possible.** pearld's `--prune <MiB>` (minimum 1536; refused with `--txindex`
  or `--addrindex`, neither of which we use) deletes old block data
  ([node/config.go](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/node/config.go)).
  The ZK certificate is stored with the block data, not in the never-pruned block index,
  which keeps only the 108-byte header
  ([node/blockchain/chainio.go](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/node/blockchain/chainio.go)
  `dbStoreBlock`, `dbFetchCertificate`;
  [node/wire/blockheader.go](https://github.com/pearl-research-labs/pearl/blob/81327bd264529c8482991980bb15ed74808f067e/node/wire/blockheader.go)
  `MaxBlockHeaderPayload`). So a pruned node's disk use is roughly the prune target plus one
  512 MiB block file, chainstate and logs.
- **Setting:** `PEARL_PRUNE_MIB=2560` in `infra/pearld` (about 40,000 blocks of history kept,
  about 3.2 GB on disk).
- **The indexer must stay ahead of pruning.** It reads every block from genesis, so it has
  to read each block before the node deletes it. It now indexes 100 blocks per database
  transaction, fetching 8 blocks at a time, with spends applied in one bulk statement.
  That should keep pace with the node's initial sync; watch the first sync to confirm. If a
  block is gone, the
  indexer stops and logs why; recovery is to empty the node's volume and resync.
- **Not affected:** the wallet API needs only blocks it hasn't indexed yet, the mempool and
  fee estimates. The pool needs only the tip (block templates).

## GPU marketplace (proposal history)

## VERIFY status

- **ARCH VERIFY 3 (Pearl-subsidised models on Together) — partially resolved, still open.**
  Together's model page lists **Gemma-4-31B-it-Pearl**: reasoning chat model by "Pearl AI",
  function calling + JSON mode, 31B params, 32K context, INT8, **$0.28 / $0.86 per 1M
  input/output tokens**, "25% discounted pricing"
  ([page](https://www.together.ai/models/gemma-4-31b-it-pearl)). But the page states
  **"This model is not available on Together's Serverless API"** and publishes no API model
  string; Together's serverless table (docs.together.ai/docs/serverless-models.md) has no
  Pearl entry. The partnership was announced 2026-05-15
  ([blog](https://www.together.ai/blog/together-ai-partners-with-pearl-research-labs)). The
  older `pearl-llama-3-3-70b-instruct-turbo` URL now redirects to the generic (dedicated-only)
  Llama 3.3 70B page. → **Not seeded.** Founder: ask Together how to access the Pearl
  endpoint (dedicated endpoint? model string?) and on what terms.
- **PRODUCT/WALLET VERIFY (official PRL ↔ WPRL bridge) — resolved 2026-12-04: none exists**
  in the official Pearl source; see "Conversions (M15)" above.
- **ARCH VERIFY 1, 2, 4 and WALLET VERIFY 1–6 — resolved 2026-12-02** from the official
  Pearl source; see "Verified Pearl facts" below.
- ARCH VERIFY 3b (resale terms): founder decision; all providers default to resale off.
- ARCH VERIFY 3c (Anthropic/Gemini formats): **resolved in M3b** from the current official
  docs (sources above).

## Verified Pearl facts

All from the official repository [pearl-research-labs/pearl](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08) at commit
`88b0d21d078979265b869a3397c9ece76defcb08` (2026-12-02), read directly from the source. Links
point at that commit.

**Software.** `pearld` (full node, a btcd fork, Go), `prlctl` (RPC client), **Oyster**
(HD wallet daemon, a btcwallet fork), the official desktop wallet (Electron app that runs
Oyster underneath), an SPV client (neutrino fork), and the vLLM miner
([README.md](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/README.md)). Building the node needs Rust (ZK-PoW verifier, cgo) and Go 1.26
with build tags `xmss,zkpow` ([node/Dockerfile](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/Dockerfile),
[Taskfile.yml](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/Taskfile.yml)).

**Networks** ([node/chaincfg/params.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/chaincfg/params.go),
[node/params.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/params.go)):

| Network | Bech32 HRP | P2P port | RPC port | BIP-44 coin type |
| --- | --- | --- | --- | --- |
| mainnet | `prl` | 44108 | 44107 | 808276 (`HDCoinTypePearl`) |
| testnet | `tprl` | 44110 | 44109 | 1 |
| testnet2 | `tprl` | 44112 | 44111 | 1 |
| regtest | `rprl` | 18444 | 18334 | 1 |

Regtest supports CPU block generation (`GenerateSupported: true`; `generate` RPC needs
`--miningaddr`).

**WALLET VERIFY 1 — signatures: secp256k1 Schnorr (BIP-340), Taproot key path.** Standard
BIP-340/341 tagged hashes (`BIP0340/*`, `TapSighash`, `TapLeaf`, `TapBranch`, `TapTweak`)
([chainhash/hash.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/chaincfg/chainhash/hash.go)); the Taproot sighash follows the
BIP-341 layout with no extra fields ([txscript/sighash.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/txscript/sighash.go)).
**XMSS** (post-quantum, stateful, max 32 signatures per key, 2340-byte signatures) exists
only as an *additional* tapscript opcode `OP_CHECKXMSSSIG` (0xde) for an optional
post-quantum spend path ([xmss/README.md](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/xmss/README.md),
[txscript/opcode.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/txscript/opcode.go)). The wallet code does not use XMSS. →
**The wallet plan in WALLET.md holds** (`@noble/curves` Schnorr + `@scure/*`); no re-plan
needed.

**WALLET VERIFY 2 — addresses: bech32m, witness v1+ only.** Only **Taproot** (witness v1,
`prl1p…`) and **P2MR** (witness v2, BIP-360 pay-to-merkle-root, post-quantum) addresses
decode; witness v0 and legacy (base58) addresses are rejected
([btcutil/address.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/btcutil/address.go)).

**WALLET VERIFY 3 — derivation (official-wallet compatible).** 12-word **BIP-39** mnemonic
(128-bit entropy), standard PBKDF2 seed with an **empty passphrase**; Oyster also accepts a
hex seed on import ([wallet/walletsetup.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/wallet/walletsetup.go)). Standard **BIP-32**
(`HMAC-SHA512("Bitcoin seed")`, [hdkeychain/extendedkey.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/btcutil/hdkeychain/extendedkey.go)).
The only key scope is **BIP-86**: `m/86'/808276'/0'/{0,1}/i` on mainnet (coin type 1 on
test networks), Taproot key-path addresses for both receive and change
([waddrmgr/scoped_manager.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/wallet/waddrmgr/scoped_manager.go)). Extended-key version
bytes: mainnet `0x04b2430c`/`0x04b24746` (zprv/zpub prefixes), testnet/regtest
`0x045f18bc`/`0x045f1cf6` (vprv/vpub).

**WALLET VERIFY 4 — transaction format.** Bitcoin's: `MsgTx{Version, TxIn, TxOut, LockTime}`,
segwit marker `0x00`, default tx version 1 ([wire/msgtx.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/wire/msgtx.go)).

**WALLET VERIFY 5 — units and relay policy.** **1 PRL = 10^8 grains** (`GrainPerPearl`,
[btcutil/const.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/btcutil/const.go)); `MaxGrain` = 21e9 PRL (an amount sanity bound,
not the supply schedule). Default min relay fee **1000 grains/kB**
([mempool/policy.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/mempool/policy.go)). Dust: btcd's rule, an output is dust if
`value × 1000 < 3 × (serializedSize + 41 + vsize(107-byte witness)) × relayFee`, which works
out to **< 333 grains** for a Taproot or P2MR output at the default fee (derived from that
code).

**WALLET VERIFY 6 — network params:** see the table above.

**ARCH VERIFY 1 — node RPC: btcd-compatible JSON-RPC.** Includes `getblock`,
`getblockheader`, `getrawtransaction`, `sendrawtransaction`, `testmempoolaccept`,
`estimatefee`, `gettxout`, `gettxspendingprevout`, `getcfilter`, `getblockchaininfo`,
`searchrawtransactions` and `generate` (regtest) ([node/rpcserver.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/rpcserver.go)).

**ARCH VERIFY 2 — indexer.** No Electrum-style server exists. The node offers `--txindex`
and `--addrindex` (makes `searchrawtransactions` available, address history) plus BIP-158
compact filters ([node/config.go](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/node/config.go)). → M7 builds a small indexer worker
on top of those RPCs instead of running a separate indexer.

**ARCH VERIFY 4 — miners serve OpenAI-compatible HTTP.** The vLLM miner's entry point runs
`vllm serve` (vLLM's OpenAI-compatible server: `/v1/chat/completions`, `/v1/models`) on the
port given, 8000 in the official examples, with model ids like
`pearl-ai/Llama-3.1-8B-Instruct-pearl`; mining shares go to `pearl-gateway`
([miner/vllm-miner/entrypoint.sh](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/miner/vllm-miner/entrypoint.sh),
[miner/vllm-miner/README.md](https://github.com/pearl-research-labs/pearl/blob/88b0d21d078979265b869a3397c9ece76defcb08/miner/vllm-miner/README.md)).

**Still open:** P2MR and XMSS spend paths are not needed to send or receive with the
official wallet (it uses BIP-86 Taproot only). Nacre's wallet will receive on BIP-86 Taproot
and must accept P2MR (`prl1z…`) addresses as destinations; spending from P2MR/XMSS is out of
scope until Pearl's own wallet supports it.

## Official token: Deflational PRL (DPRL) on Robinhood Chain — 2026-12-05 (founder's decision)
- The founder named `0xe03508402f7bd0c72a6104fd71b3ab71e45bea15` on Robinhood Chain as the
  official Erica CFO Labs token. It is shown on the homepage (#token) and pinned on @EricaCFO.
- Read from the contract via https://rpc.mainnet.chain.robinhood.com (eth_chainId 0x1237 = 4663):
  name() "Deflational PRL", symbol() "DPRL", decimals() 18, totalSupply() 10^27 (1,000,000,000
  DPRL); owner() reverts. Its deflation mechanics were not verified (no verified source read), so
  the site and posts make no claims about them, or about price.
- DPRL is an ERC-20 on Robinhood Chain, separate from Pearl's native PRL coin; the copy says so.

## Production Pearl node and pool services deployed — 2026-12-05 (founder: "fix the wallet, deploy the pool")
- **Why the wallet was down.** Production had no Pearl node and the API ran with
  `PEARL_NETWORK=regtest` and no `PEARL_RPC_URL`, so `/wallet/tip` answered `chain_unavailable`
  and the wallet page showed "The wallet service is unavailable right now".
- **Railway (project imaginative-determination, EU West).** New service `pearld` (root
  `infra/pearld`, Dockerfile, 5 GB volume at `/root/.pearld`, `PEARL_PRUNE_MIB=2560`, RPC user
  `nacre`, a 48-character random RPC password generated straight into Railway and never shown).
  API: `PEARL_NETWORK=mainnet`, `PEARL_RPC_URL=http://pearld.railway.internal:44107`, user and
  password as references to the `pearld` service. Commit 26de84c (pruned node, batched
  indexer) went to `phase-1` as 61505df.
- **Pool service** `pool` (root `apps/pool`, Dockerfile, same database and node references,
  `POOL_FEE_BPS=1000`). It refuses to start until `POOL_FEE_ADDRESS` is set; the founder will
  create that Taproot address offline. The API has no `POOL_STRATUM_URL` and there is no TCP
  proxy yet, so the pool is not offered on the site (founder: run and test it, don't announce
  it before the legal review).
- **Pearl version.** Our image is v1.5.8, the latest published release
  (`gh release list -R pearl-research-labs/pearl`, 2026-12-05). Many mainnet peers report
  `pearld:1.6.0`, which has no published release yet; watch for it.
- **Railway CLI note.** `railway environment edit --service-config` (CLI 5.64.1) reported "No
  changes to apply" for root directory, builder and region; the settings were applied with the
  GraphQL `serviceInstanceUpdate` mutation instead.

## Wallet "synced" flag compares the node with its peers — 2026-12-05
- **Bug.** `/wallet/tip` reported `synced: true` whenever the index matched our own node, so a
  node still downloading the chain (block 30,000 of ~152,900) looked current.
- **Pearl facts (pearl@81327bd).** `getblockchaininfo` sets `headers` equal to `blocks` and never
  sets `initialblockdownload` (node/rpcserver.go `handleGetBlockChainInfo`). The node's own
  "current" rule is: past the latest checkpoint and tip newer than 24 hours
  (node/blockchain/chain.go `isCurrentAt`), too loose for balances. `getpeerinfo` gives each
  peer's `startingheight` (from its version message) and `currentheight` (raised on block
  announcements) (node/btcjson/chainsvrresults.go, node/peer/peer.go).
- **Rule** (`apps/api/src/chain/sync-status.ts`): network height = median of the peers' best
  heights; the node is synced within 2 blocks of it; no peer heights = not synced (regtest
  excepted). `synced` = node synced and index caught up. The tip also returns `networkHeight`
  and `nodeSynced`. Deployed as 414b051; live answer at 12:22 UTC: node 70,000, network 152,917,
  `synced: false`.

## Pool opened publicly; chain index cleared; email links need a click — 2026-12-06
- **Pool.** `POOL_FEE_ADDRESS` set (founder's offline Taproot address). Railway TCP proxy
  `switchback.proxy.rlwy.net:14976` → pool port 3333 (GraphQL `tcpProxyCreate`). API has
  `POOL_STRATUM_URL=stratum+tcp://switchback.proxy.rlwy.net:14976`, `POOL_FEE_BPS=1000`;
  `/api/pool` reports `enabled: true`. Test through the proxy: `mining.subscribe` →
  extranonce1 + size 4, `mining.authorize` → true, then `mining.set_difficulty` and a live
  `mining.notify`. No shares tested (needs an H100/H200). Founder approved opening and
  announcing it. A `pool.ericacfo.com` CNAME is optional and not set.
- **Chain index cleared.** The pruned node deleted blocks before the indexer read them, so the
  index stalled at 64,857 and filled the Supabase Free plan (0.5 GB). With the founder's OK,
  `chain_txouts` and `chain_blocks` were emptied and the indexer turned off. Wallet balances
  are unavailable until a smaller index (unspent outputs + recent history) replaces it.
- **Railway deploy failures** were one-off Railpack builds of new services before their
  Dockerfile settings applied. Watch patterns now keep `pearld` and `pool` from redeploying on
  unrelated pushes.
- **Email links.** Supabase auth logs showed a recovery link verified once, then three more
  `POST /verify` calls failing with `otp_expired`: something (mail scanner or link preview)
  opens links too. `/auth/confirm` verified on GET, so a scanner could spend a signup token
  before the person clicked. Now GET redirects to `/auth/verify`, a page with a button; the
  button POSTs the token to `/auth/confirm`, which checks Origin/Referer host and only then
  calls `verifyOtp` (303 to `next` or `/auth/error`). Emails already sent keep working.
