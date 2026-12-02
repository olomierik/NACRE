# Nacre — Product spec

## One-liner
One API for every AI model — Claude, GPT, Gemini, open-source — with the cheapest prices
on open models thanks to GPUs that also mine Pearl, and a built-in Pearl wallet for the
people who run them.

## Positioning
- **All models, one key:** developers reach Anthropic, OpenAI, Google, OpenRouter, Groq,
  Together and Pearl miners through one OpenAI-compatible endpoint, one bill, automatic
  fallback when a provider fails.
- **Cheapest open models:** Pearl-subsidised inference is where we beat everyone on price.
- **Bring your own key (BYOK):** developers can plug in their own Anthropic/OpenAI/etc.
  keys and use Nacre purely for routing, fallback, analytics and one dashboard.
- **Main competitor: OpenRouter.** Our differentiators: Pearl-subsidised pricing, miner
  network (GPU owners earn), built-in wallet, BYOK with no markup on tokens.

## Why now
Pearl (PRL) is a proof-of-useful-work Layer-1 (mainnet April 2026). Miners do matrix
multiplication — the same work as AI inference — so a miner serving real AI requests earns
twice: block rewards plus inference fees. In practice most mining today produces no AI
output because miners have no paying demand. Nacre supplies that demand, and passes part
of the mining subsidy to developers as lower prices.

## Users
| User | Wants | Gets from Nacre |
|---|---|---|
| **Developer** (global) | Cheap, reliable LLM API, drop-in for OpenAI SDK | API key, OpenAI-compatible endpoint, usage dashboard, prepaid credits |
| **Miner / GPU owner** | More income per GPU | Paid inference jobs on top of mining, earnings dashboard, payouts |
| **PRL holder** | Safe place to hold/send PRL | Non-custodial wallet with mistake-proofing |

## Core features by phase
**Phase 1 — Developer API (no GPUs needed)**
- Sign up / login (email + password, optional Google), 2FA (TOTP).
- Create/revoke API keys.
- `POST /v1/chat/completions` (incl. streaming), `GET /v1/models` — OpenAI-compatible.
- Routing across upstream providers via adapters:
  - OpenAI-compatible: Together AI (incl. Pearl-subsidised models), OpenRouter, OpenAI,
    Groq, DeepSeek, Mistral (each is just config).
  - Native-format adapters: Anthropic (Claude) and Google (Gemini).
- Model catalogue: unified model ids (e.g. `anthropic/claude-…`, `openai/gpt-…`,
  `pearl/gemma-…`) plus aliases like `auto-cheap` / `auto-fast` that let the router pick.
- Fallback chains: if one provider fails before the first token, retry an equivalent model
  on another provider (only where the account allows cross-provider fallback).
- **BYOK**: save own provider keys per account; requests for that provider use the
  developer's key, billed by the provider to them; Nacre charges a platform fee.
- **Resale gating**: each provider has a `resaleAllowed` flag set by admin after reviewing
  its terms; if false, its models are available **only via BYOK**.
- Prepaid credits via Stripe; usage metering per request (input/output tokens).
- Dashboard: usage, spend, keys, playground, docs page.

**Phase 2 — Compute network (Pearl miners as providers)**
- Miner signup, register an OpenAI-compatible vLLM endpoint (the Pearl vLLM miner).
- Health checks, latency/reliability scoring, spot-check verification.
- Router sends a share of traffic to miners; earnings ledger per miner.
- Payouts (PRL and/or USDT) on a schedule, above a minimum threshold.

**Phase 2 — Wallet (web)**
- Create / import wallet (seed phrase), encrypted locally.
- Receive (address + QR), send, balance, history, fee estimate.
- Wrong-network / fake-token guard.
- Miner payout address auto-filled from the built-in wallet (user can override).

**Phase 3 — Miner agent**
- One-command installer (Linux, Docker) that sets up Pearl node connectivity, the vLLM
  miner, and a Nacre agent which registers the GPU, reports health, and receives jobs
  through an outbound connection (no open ports needed).

**Phase 4 — Mobile wallet + conversions**
- Expo app sharing `wallet-core`.
- PRL ↔ WPRL / USDT conversion via third-party bridge/swap with a small fee (VERIFY
  official bridge and legal requirements first).

## Business model
1. Margin on inference: developer price − provider cost. Target 15–30% on Pearl/open
   models; small convenience markup (~5%) on frontier models we're allowed to resell.
1b. BYOK platform fee: monthly plan (free tier up to N requests) or a small % of the
   equivalent token value — we never pay for the tokens.
2. Miner network fee: % of inference earnings routed to miners (target 10–15%).
3. Developer premium tier: higher rate limits, priority routing, SLA.
4. (Phase 4) Small fee on in-wallet conversions.

## Success metrics
- Phase 1: 100 paying developers, < 1% failed requests after retries, p95 time-to-first-
  token within 20% of the upstream provider.
- Phase 2: 25 active miners, ≥ 20% of traffic served by miners at equal-or-better quality.

## Out of scope (for now)
- Training jobs, fine-tuning, image/video models.
- Custodial wallet, fiat on/off-ramp run by us, our own token.
- Any smart contracts on Pearl (Pearl is a Bitcoin-style UTXO chain).

## Risks
- Pearl subsidy shrinks if PRL price or block rewards fall → router is provider-agnostic
  so Nacre survives on any cheap GPU supply.
- Miner output quality/honesty → spot checks + reputation, conservative traffic shares.
- Wallet security incidents → non-custodial, audited libs, external audit before mobile
  launch.
- Provider terms: reselling some providers' APIs may be restricted → per-provider
  `resaleAllowed` flag (founder reviews each provider's commercial terms), BYOK-only
  otherwise. Account bans by a provider would hit all customers → never route resold
  traffic in ways that violate usage policies; pass end-user safety requirements through.
- Regulatory: payouts and conversions may be regulated by country → payouts start in a
  form reviewed by a lawyer; conversions only via licensed third parties.
