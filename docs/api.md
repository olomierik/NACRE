# API reference

Base URL: your API deployment (for example `https://api.aetherpay.dev`). All bodies are
JSON. Every request and response schema is defined with zod in
`packages/core/src/api.ts`, so the SDKs and the server can't drift apart.

## Authentication

`Authorization: Bearer <key>`

| Key        | Prefix   | Used by                                                            |
| ---------- | -------- | ------------------------------------------------------------------ |
| Server key | `ap_sk_` | Seller middleware: events, hosted facilitator, stats.              |
| Agent key  | `ap_ak_` | Agent SDK: authorize, complete, me. Each key belongs to one agent. |

Keys are stored as SHA-256 hashes, can be revoked in the dashboard, and are rate limited
per key. Using the wrong kind of key returns `403`.

Errors look like `{ "error": { "code": "…", "message": "…" } }`.

## Agent endpoints (`ap_ak_`)

### `POST /v1/agent/authorize`

Asks to pay. The server checks agent status, budgets and policies inside a transaction
that holds a row lock on the project.

```json
{
  "url": "https://api.example.com/forecast",
  "method": "GET",
  "scheme": "exact",
  "network": "eip155:8453",
  "asset": "0x8335…2913",
  "amount": "10000",
  "payTo": "0x…",
  "idempotencyKey": "optional-8-to-128-chars"
}
```

→ `{ "authorized": true, "authorizationId": "…", "expiresAt": "…", "amountUsd": "0.01" }`
or `{ "authorized": false, "code": "DAILY_LIMIT", "reason": "…" }`.

The authorization counts against the agent's limits until it is completed or expires.
Sending the same `idempotencyKey` again returns the original authorization.

### `POST /v1/agent/payments/:id/complete`

```json
{ "status": "settled", "transaction": "0x…", "payer": "0x…", "httpStatus": 200, "latencyMs": 412 }
```

`status` is `settled`, `failed` or `canceled`. A payment can only be completed once
(`409` after that).

### `GET /v1/agent/me`

Returns the agent, the policies that apply to it, spend per period and remaining budget.

## Seller endpoints (`ap_sk_`)

### `POST /v1/events`

`{ "events": [ … up to 100 … ] }`. Each event has `type` (`payment.verified`,
`payment.verify_failed`, `payment.settled`, `payment.failed`), `paymentId` (a hash of the
payment payload), `occurredAt`,
`resource`, `scheme`, `network`, `asset`, `amount`, `payTo`, and optionally `payer`,
`transaction`, `facilitatorId`, `latencyMs`, `errorReason`. Ingestion is idempotent per
`paymentId`, and status only moves forward.

### `POST /v1/facilitators/observations`

`{ "observations": [{ "facilitatorId", "operation", "network", "ok", "latencyMs", "occurredAt" }] }`

### `GET /v1/facilitators/stats`

Success rate and latency per facilitator and network over the last hour.

### Hosted facilitator: `GET /facilitator/supported`, `POST /facilitator/verify`, `POST /facilitator/settle`

The standard x402 facilitator HTTP API (`{ paymentPayload, paymentRequirements }`),
served by the project's Smart Router. Point any x402 resource server at
`<api>/facilitator` and add the server key as a bearer header. Every verify and settle is
recorded as a payment and fires webhooks.

## Bonded guarantees

Public (no key): `GET /v1/guarantees?url=`, `GET /v1/guarantees/:id`,
`GET /v1/guarantees/:id/reliability?range=7d|30d|90d`, `GET /v1/payouts/:buyerAddress`,
`POST /v1/payouts/:buyerAddress/claim`, `POST /v1/receipts`. Server key:
`POST /v1/guarantees/:id/link`, `POST /v1/guarantees/:id/maintenance`, `POST /v1/disputes`.
Monitors sign their requests instead of using a key. Bodies, answers and the settlement
rules are in [guarantees.md](guarantees.md#rest-api).

## Skills marketplace

Public: `GET /v1/skills?q=&category=`, `GET /v1/skills/categories`, `GET /v1/skills/:slug`.
With a connection's agent key: `POST /v1/agent/skills/:slug/run`, `POST /v1/agent/skills/:slug/read`,
`POST /v1/agent/skills/:slug/pin`, `GET /v1/agent/skills/mine`, `GET /v1/agent/skills/account`.
The Claude connector is `POST /mcp/skills` (MCP, Streamable HTTP), signed in with OAuth 2.1
(`/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/token`). Details in
[skills.md](skills.md).

## Health

- `GET /health` returns `200` while the process is up.
- `GET /ready` returns `200` once the database answers. Use it for load balancer checks.
