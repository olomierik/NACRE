# Nacre — Architecture

## Is there a backend? Yes.
The wallet's keys live only on the user's device, but almost everything else needs a
server: the inference API and router, auth, API keys, billing and metering, the miner
registry and health checks, earnings and payouts, and a chain indexer so wallets can see
balances and broadcast transactions without each user running a Pearl node.

## High-level diagram
```
 Developers (OpenAI SDK)            Browser / Mobile (wallet keys stay here)
          │                                   │
          ▼                                   ▼
   ┌──────────────────────── apps/api (Fastify) ───────────────────────┐
   │  /v1/* inference gateway   /api/* dashboard API   /wallet/* chain  │
   │        │                         │                     │            │
   │  packages/router            Auth, keys,           Chain service      │
   │  (select + fallback)        billing, ledger       (UTXOs, history,   │
   │        │                    BYOK vault             broadcast, fees)  │
   │  packages/providers              │                     │            │
   │  (format adapters)               │                     │            │
   └────────┼─────────────────────────┼─────────────────────┼────────────┘
            │                         │                     │
   ┌────────▼──────────────┐  PostgreSQL + Redis      Pearl node (pearld)
   │ Upstream providers     │  BullMQ workers:        + indexer
   │ openai_compat adapter: │  health checks, metering
   │   Together, OpenRouter,│  rollups, payouts, indexer
   │   OpenAI, Groq, …      │
   │ anthropic adapter      │
   │ gemini adapter         │
   │ Pearl miners ◄─────────┼── apps/agent (outbound WebSocket, or the miner's HTTPS URL)
   └────────────────────────┘
```

## Services (keep to these)
1. **api** — single Fastify app with route modules: `inference`, `auth`, `keys`,
   `billing`, `providers`, `miners`, `payouts`, `wallet-chain`, `admin`.
2. **worker** — same codebase, separate process running BullMQ queues: `health-check`,
   `usage-rollup`, `stripe-events`, `payouts`, `chain-indexer`, `spot-check`.
3. **web** — Next.js dashboard (developer console, miner console, wallet, admin).
4. **pearl node** — `pearld` + indexer, run by us. Testnet/regtest in dev; production
   runs Pearl's official image from `infra/pearld` (docs/SETUP.md §14).
5. **payout signer** (Phase 2, `apps/payout-signer`) — isolated process holding the hot
   wallet key for payouts. It pulls admin-approved batches from the API, checks their
   Ed25519 signature, applies its own caps, signs, and reports the transaction back.
   Never exposed publicly: no inbound ports.
6. **pool** (Phase 5, `apps/pool`, Go) — Nacre mining pool: Pearl Stratum v1 server for
   miners (public TCP port), share verification with pearld's own `zkpow` verifier (cgo +
   Pearl's Rust zk-pow library), block templates and submission through our mainnet
   `pearld`. Block rewards are split inside the coinbase, so the pool holds no keys and no
   funds. Writes `pool_shares`, `pool_blocks`, `pool_payouts`; the api reads them. Go was
   approved 2026-12-05 because only pearld's Go package can verify a share at the pool's
   target (docs/DECISIONS.md, M20).

## Inference request flow
1. Client calls `POST /v1/chat/completions` with `Authorization: Bearer nk_live_…`.
2. Auth: hash key → lookup (Redis cache 60s) → account, status, rate limit (Redis token
   bucket per key and per account).
3. Balance check: account must have ≥ estimated max cost (`max_tokens` × output price +
   prompt estimate). Place a **hold** in Redis.
4. Router selects provider (see below), forwards request (stream or not).
5. On upstream error/timeout before first token: retry next provider (max 2 retries).
   After first token streamed: no retry; return error event.
6. Count tokens from upstream `usage` (or tokenizer estimate if missing, flagged).
7. Write `usage_event` + ledger debit (idempotent by request id), release hold.
8. If provider is a miner: write miner earning ledger credit.
9. Response includes header `x-nacre-provider` (anonymised id) and `x-request-id`.

## Provider adapters (`packages/providers`)
Internal canonical format = OpenAI Chat Completions (messages, tools/function calling,
`response_format`, streaming chunks, `usage`). Interface:
```ts
interface ProviderAdapter {
  kind: 'openai_compat' | 'anthropic' | 'gemini';
  chat(req: CanonicalChatRequest, ctx: UpstreamCtx): Promise<CanonicalChatResponse>;
  chatStream(req: CanonicalChatRequest, ctx: UpstreamCtx): AsyncIterable<CanonicalChunk>;
  listModels?(ctx: UpstreamCtx): Promise<UpstreamModel[]>;
  mapError(e: unknown): CanonicalError;   // → OpenAI error shape + retryable flag
}
```
- `UpstreamCtx` = baseUrl, credential (platform key **or** decrypted BYOK key),
  upstreamModelName, timeouts, extra headers (e.g. OpenRouter attribution headers).
- **openai_compat**: passthrough with model-name rewrite; strip unsupported params per
  provider capability flags.
- **anthropic**: map system messages to the top-level system field, user/assistant
  content blocks, images, tools ↔ tool_use/tool_result, stop reasons, streaming events →
  OpenAI chunks, usage tokens. Consult current Anthropic API docs (docs.claude.com);
  don't rely on memory.
- **gemini**: same idea for Google's API. Consult current docs.
- Capability flags per model (`supportsTools`, `supportsVision`, `supportsJsonMode`,
  `maxOutputTokens`); gateway returns a clear 400 if a request needs a capability the
  chosen model lacks, and router only considers capable providers.
- Each adapter has contract tests with recorded fixtures (non-stream, stream, tool call,
  error) so format changes are caught.

## BYOK (bring your own key)
- `ProviderCredential` rows per account per provider; encrypted with envelope encryption
  (data key per row, wrapped by master key from env/KMS).
- Resolution per request: if account has BYOK for the chosen provider and the account's
  policy is `byok_first` (default when BYOK exists) → use it; else platform key, only if
  `provider.resaleAllowed`.
- BYOK requests: ledger records a `platform_fee` (not token cost); usage still metered
  for analytics. Upstream 401/403 on a BYOK key → mark credential invalid, email the user,
  never silently fall back to a paid platform key unless the account opted in.
- UI: add key, test key (cheap `models` call), show last 4 chars, rotate, delete.

## Routing (`packages/router`)
Pure function: `selectProviders(request, candidates, stats, policy) → ordered list`.
- Requested model is either a concrete unified id (`anthropic/claude-…`) → candidates
  are providers serving that exact model (e.g. Anthropic direct, or OpenRouter), or an
  alias (`auto-cheap`, `auto-fast`, `auto-best`) → candidates from an admin-defined
  equivalence group.
- Filter: supports model + required capabilities, credential available (BYOK or
  resale-allowed platform key), healthy, not circuit-broken, within capacity.
- Cross-provider fallback to a *different* model only if the request used an alias or
  the account enabled `allowModelFallback`.
- Score: `w_price * normPrice + w_latency * normP95TTFT + w_fail * failRate
  + w_trust * (1 - trustScore)`; lower is better.
- Miner share: policy caps share of a model's traffic to miners (start 10%, raise per
  miner as trust grows). Low-trust miners only get non-premium traffic.
- Circuit breaker: 5 consecutive failures or > 20% failures in 2 min → open 60s.
- Stats from Redis (EWMA latency, rolling failure rate), updated after every request.

## Miner verification (Phase 2)
- Health check every 30s: `/v1/models` and a tiny completion.
- Spot checks: ~1–2% of traffic duplicated to a trusted reference provider with
  `temperature=0` prompts from a fixed suite; compare outputs (exact/embedding similarity).
  Failures reduce `trust_score`; repeated failures → suspended, unpaid earnings for
  flagged requests withheld.
- Miner must declare exact model id; mismatch = suspension.

## Miner agent (Phase 3, `apps/agent`)
- A Python agent on the GPU box opens **one outbound WebSocket** to the API
  (`/agent/v1/connect`, agent token `nat_…`). The box exposes no port: Pearl's vLLM miner
  listens on 127.0.0.1, and the API sends inference jobs down the socket. Agent endpoints
  have base URL `agent://<id>/v1`; the gateway and the miner checks hand those to the
  agent hub (`apps/api/src/modules/agents`) instead of making an HTTP call.
- With several API instances, Redis records which instance holds each agent's socket, and
  the other instances relay requests to it over pub/sub. No new service.
- The one-line installer (`GET /agent/install.sh`) sets up Docker, the NVIDIA Container
  Toolkit and three containers: Pearl's `pearld` (solo mining; left out in pool mode),
  Pearl's vLLM miner and the agent. A systemd timer pulls the latest images every 6 hours.
  Details: DECISIONS "Miner agent (M13)".

## Wallets (web and mobile)
- `packages/wallet-core`: keys, addresses, transaction building and signing (no network).
- `packages/wallet-app`: what both wallet apps share: the encrypted vault format, the
  wallet session (unlock, lock, auto-lock, sign), the mistake-proofing guards, the public
  `/wallet` API client and the coin scan. Storage is passed in: IndexedDB on the web,
  secure store plus a settings file on the phone.
- `apps/web` (`/dashboard/wallet`) and `apps/mobile` (Expo, Phase 4) are the UIs. Both
  sign on the device and send only signed transactions to `/wallet/broadcast`. Details:
  WALLET.md and DECISIONS "Mobile wallet (M14)".

## Data model (Prisma, abbreviated — Claude Code expands)
```
User(id, email, passwordHash, totpSecretEnc?, role[developer|miner|admin], createdAt)
Account(id, ownerUserId, name, status, creditLimitMicros default 0)
ApiKey(id, accountId, prefix, hash, name, lastUsedAt, revokedAt?, createdAt)
Model(id, slug e.g. "anthropic/claude-x", family, vendor, contextLength,
      inputPriceMicrosPer1M, outputPriceMicrosPer1M, supportsTools, supportsVision,
      supportsJsonMode, maxOutputTokens, active)
ModelAlias(alias e.g. "auto-cheap", modelIds[] ordered, policy json)
Provider(id, adapter[openai_compat|anthropic|gemini], kind[platform|miner], name, baseUrl,
         platformKeyEnc?, resaleAllowed bool, extraHeaders json, minerId?,
         status[active|paused|suspended], trustScore, createdAt)
ProviderModel(providerId, modelId, upstreamModelName, costInPer1M, costOutPer1M,
              maxConcurrency, capabilityOverrides json)
ProviderCredential(id, accountId, providerId, keyCiphertext, wrappedDataKey, last4,
                   status[valid|invalid], lastCheckedAt, createdAt)   -- BYOK
AccountSettings(accountId, byokPolicy[byok_first|byok_only|platform_only],
                allowModelFallback bool, logPrompts bool, plan[free|pro|team])
Miner(id, userId, displayName, payoutAddress, payoutAsset[PRL|USDT], status, createdAt)
UsageEvent(id, requestId unique, accountId, apiKeyId, modelId, providerId,
           credentialSource[platform|byok], inputTokens, outputTokens, cachedTokens,
           priceMicros, costMicros, platformFeeMicros, latencyMs, ttftMs, status, createdAt)
LedgerEntry(id, idempotencyKey unique, accountId?, minerId?, type[topup|usage|
           platform_fee|subscription|refund|miner_earning|payout|payout_reversal|adjustment], amountMicros (signed), currency, refId, createdAt)
StripeEvent(id, stripeEventId unique, type, processedAt)
PayoutBatch(id, status[draft|approved|signing|broadcast|confirmed|failed|cancelled],
       usdMicrosPerPrl?, totalMicros, totalGrains?, payload?, signature?, txid?, rawTx?,
       feeGrains?, failureReason?, createdById?, approvedById?, approvedAt?, broadcastAt?,
       confirmedAt?, createdAt)
Payout(id, batchId, minerId, amountMicros, amountGrains?, address, firstPayout,
       status[pending|approved|broadcast|confirmed|failed|excluded|cancelled], createdAt)
       -- PRL only for now (M12); USDT later
SpotCheck(id, providerId, promptId, passed, score, createdAt)
AuditLog(id, actorUserId, action, target, meta json, ip, createdAt)
-- wallet-chain (indexer)
ChainBlock(height, hash, time)
ChainTxOut(txid, vout, address, valueGrains, spentByTxid?, height)
WatchedAddress(address, firstSeenAt)   -- addresses registered by wallets (xpub never stored)
```
Balances = `SUM(amountMicros)` from `LedgerEntry` (materialised view or cached rollup).

## Public API surface
**Inference (OpenAI-compatible):** `GET /v1/models`, `POST /v1/chat/completions`
(stream + non-stream), later `POST /v1/completions`, `POST /v1/embeddings`.
Errors use OpenAI error shape.

**Dashboard API (`/api`, session cookie + CSRF):** auth (signup, login, logout, 2FA),
keys CRUD, BYOK credentials (add/test/rotate/delete), account routing settings,
usage (by day/model/key/provider), billing (checkout session, history), miners
(register, endpoints, earnings, payouts), admin (providers, models, prices, miners).

**Wallet chain API (`/wallet`, public, rate limited, no auth needed):**
`POST /wallet/utxos {addresses[]}`, `POST /wallet/history {addresses[]}`,
`GET /wallet/fee-estimate`, `POST /wallet/broadcast {rawTxHex}`, `GET /wallet/tip`.
The server only ever sees public addresses and signed transactions.

## Security baseline
- Argon2id password hashing; TOTP 2FA required for miners and admins.
- Session cookies: httpOnly, secure, sameSite=lax; CSRF tokens on dashboard mutations.
- Rate limits: per IP (auth routes), per key, per account, per wallet endpoint.
- Encrypt provider API keys and TOTP secrets at rest (AES-256-GCM, key from env/KMS).
- Strict CSP on web app, especially wallet pages (no third-party scripts there).
- Audit log for admin actions, key creation/revocation, payout address changes
  (payout address change → 48h payout hold + an email to the owner through Resend,
  see DECISIONS "Product emails (M17)").
- Observability: pino logs (redact auth headers, never log prompts by default),
  OpenTelemetry traces, Sentry (with wallet pages scrubbing everything).
- Prompt/response data: not stored by default; opt-in logging per account.

## Deployment (initial)
- api + worker: Docker on Fly.io / Railway / a VPS; Postgres managed (Neon/RDS);
  Redis managed (Upstash/Redis Cloud).
- web: Vercel or same host.
- pearld + indexer: dedicated VPS with enough disk; not publicly exposed except P2P port.
- payout signer: separate small VPS / container with no inbound internet.

## VERIFY list (resolve before the related milestone)
1. Pearl node RPC interface — btcd-compatible JSON-RPC? Which methods (getblock,
   getrawtransaction, sendrawtransaction, estimatefee)?
2. Is there an existing indexer (Electrum-style) for Pearl we can run instead of writing one?
3. Exact upstream model names and prices of Pearl-subsidised endpoints on Together AI
   (and any on Liquid Inference).
3b. Resale terms for each provider (Together, OpenRouter, Anthropic, OpenAI, Google,
   Groq…) — **founder decision**, not code; default every provider to
   `resaleAllowed=false` until the founder flips it in admin.
3c. Current request/stream formats of the Anthropic and Gemini APIs — read official docs
   when building the adapters.
4. ~~Pearl vLLM miner exposes an OpenAI-compatible HTTP API? Which port/paths?~~
   **Resolved (M10):** yes — `vllm serve` on port 8000; see DECISIONS.md "Miner onboarding".
5. Wallet items in `docs/WALLET.md`.
