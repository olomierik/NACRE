# Security model

## Keys and custody

- **Privex Labs is non-custodial.** Agents sign with their own keys in their own process.
  The API authorizes _intents_ (URL, network, asset, amount, recipient) and never sees a
  private key or a signature it could replay.
- Privex Labs API keys are random 32-byte secrets. Only their SHA-256 hash is stored, and a
  key is shown once when created. Revoking a key takes effect on its next request.
- Webhook secrets and facilitator credentials are encrypted at rest with AES-256-GCM
  using `AETHERPAY_ENCRYPTION_KEY`. The dashboard never shows them again after creation.
- The SDKs log nothing by default, and never log keys, signatures or payment headers.

## Where limits are enforced

| Layer                                                    | What it enforces                                  | Can be bypassed by                     |
| -------------------------------------------------------- | ------------------------------------------------- | -------------------------------------- |
| Agent SDK hard cap (`maxPerRequestUsd`) and local policy | Per-request cap, every policy rule                | Someone who modifies the agent's code  |
| **Privex Labs API** (authoritative)                      | Agent paused, budgets, project and agent policies | Nothing that has to go through the API |
| Wallet balance                                           | Total exposure                                    | Nothing                                |

Server enforcement only applies if the agent asks the API before signing, which the SDK
always does with `serverAuthorization: 'required'` (the default). An agent process that
holds its own key could in principle sign without asking. For hard guarantees, fund agent
wallets with only what you are prepared to lose, and keep the key in a separate signing
service the agent cannot change. Server-side policy is a strong control, not a
replacement for wallet hygiene.

The API fails closed. If it cannot read a policy, the payment is denied. If the SDK cannot
reach the API, it refuses to pay unless you opted into `best-effort`.

## Race conditions

Authorizations take a row lock on the project, so concurrent payments are evaluated one at
a time against spend that includes pending authorizations. Authorizations expire
(`AUTHORIZATION_TTL_SECONDS`, default 600) so abandoned ones release their budget.

## Outbound requests (SSRF)

The API calls URLs that users supply: webhook endpoints, and facilitator URLs that
project admins enter in the dashboard. Both are protected at two points:

- **When the URL is saved.** HTTPS only, no embedded credentials, no `localhost`,
  `*.internal` or private IP literals.
- **At connect time, on every request.** Every address a hostname resolves to must be
  public: private, loopback, link-local, CGNAT and cloud metadata ranges are refused.
  Because the check runs at connect time, a hostname can't pass validation and then
  resolve somewhere internal (DNS rebinding). Webhooks use a guarded HTTP client (no
  redirects, 10 s timeout, response bodies capped). Facilitator calls go through x402's
  client, which uses `fetch`, so the API installs a guarded global `fetch` dispatcher at
  startup (`apps/api/src/services/outbound.ts`).

`WEBHOOK_ALLOW_PRIVATE_URLS=true` turns both checks off for local development. The API
refuses to start with it set in production.

## Dashboard

- Auth.js sessions (GitHub OAuth). The development email login only exists when
  `AUTH_DEV_LOGIN=true` and `NODE_ENV` is not `production`.
- Every server action and API route checks project membership and role. Changes to keys,
  agents, policies, webhooks and facilitators are written to an audit log.
- Security headers: HSTS, `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy.

## Natural-language policies

The LLM only proposes rules. Its output is validated against the strict policy schema,
domains and addresses that weren't in the user's text are removed, and a human reviews the
rules before they are saved. See [Policies](policies.md).

## Reporting a vulnerability

Please email the maintainers rather than opening a public issue.
