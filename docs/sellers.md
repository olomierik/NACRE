# Selling: server middleware

The seller middleware turns any route into a paid x402 endpoint. When a request has no
payment, the route answers `402 Payment Required` with a `PAYMENT-REQUIRED` header listing
the accepted options (scheme `exact`, price in USDC atomic units, asset, CAIP-2 network,
`payTo`). When a request carries a valid `PAYMENT-SIGNATURE`, the middleware verifies it
with a facilitator, runs your handler, settles, and adds a `PAYMENT-RESPONSE` header with
the transaction.

Under the hood it uses the official `@x402/core`, `@x402/evm` and `@x402/svm` packages
(Python: the official `x402` package), so any x402 v2 client can pay it, not only Privex Labs
agents.

## Configure once

```ts
import { createAetherPay } from '@aetherpay/server';

const aether = createAetherPay({
  payTo: { evm: '0xYourEvmAddress', svm: 'YourSolanaAddress' }, // or just '0x…'
  networks: ['base', 'arbitrum', 'polygon', 'solana'], // slugs or CAIP-2 ids
  apiKey: process.env.AETHERPAY_SERVER_KEY, // optional, ap_sk_…
});
```

| Option              | Default             |                                                                                                                                                 |
| ------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `payTo`             | required            | One EVM address, or `{ evm, svm }`. Each network you list needs an address for its chain family.                                                |
| `networks`          | `['base-sepolia']`  | Accepted by every route unless the route overrides it. See [Networks](networks.md).                                                             |
| `facilitators`      | x402.org (testnet)  | Facilitators for the in-process [router](router.md). Add a mainnet facilitator before accepting mainnet payments.                               |
| `strategy`          | `'balanced'`        | `'cheapest'`, `'fastest'`, `'reliable'`, `'priority'`, or custom weights.                                                                       |
| `apiKey`            | none                | Project server key. Payments are reported to Privex Labs (dashboard, analytics, webhooks).                                                      |
| `apiUrl`            | `AETHERPAY_API_URL` | Required when `apiKey` is set.                                                                                                                  |
| `hosted`            | `false`             | Send verify/settle through Privex Labs' hosted router, which uses the facilitators configured for the project in the dashboard. Needs `apiKey`. |
| `maxTimeoutSeconds` | x402 default        | How long a signed payment stays valid.                                                                                                          |
| `logger`            | silent              | Any `{ debug, info, warn, error }` logger (pino works).                                                                                         |

Prices are USD strings (`'$0.01'`, `'0.01'`), paid in USDC. To charge another token, pass
an explicit `{ amount, asset }` price as in x402.

## Express

```ts
import { aetherpayExpress } from '@aetherpay/server/express';

app.use(
  aetherpayExpress(aether, {
    'GET /forecast': { price: '$0.01', description: 'Three-day forecast' },
    'POST /summarize': { price: '$0.05' },
    'GET /premium/*': { price: '$0.25', networks: ['base'] }, // per-route override
  }),
);
```

Routes not listed stay free. Patterns are `METHOD /path` with `*` wildcards.

## Hono

```ts
import { aetherpayHono } from '@aetherpay/server/hono';

app.use(aetherpayHono(aether, { 'GET /joke': { price: '$0.005' } }));
```

## Next.js (and any fetch runtime)

`withPayment` wraps a route handler. It works in Next.js App Router, Bun, Deno and Cloudflare
Workers.

```ts
// app/api/report/route.ts
import { withPayment } from '@aetherpay/server/fetch';

export const GET = withPayment(aether, { price: '$0.10', description: 'Market report' }, (req) =>
  Response.json({ report: '…' }),
);
```

Settlement happens before the response is returned. If your handler returns a status of
400 or higher, the payment is **not** settled and the buyer is not charged.

## FastAPI (Python)

```bash
pip install "aetherpay-fastapi[svm]"
```

(While it is unpublished, install from this repo with `pip install -e python/aetherpay-fastapi`.)

```python
from aetherpay import AetherPay, Route

aether = AetherPay(pay_to_evm="0xYourAddress", networks=["base", "arbitrum"])
aether.install(app, {
    "GET /forecast": Route(price="$0.01", description="Three-day forecast"),
    "GET /premium/*": "$0.25",
})
```

With `AETHERPAY_SERVER_KEY` set (or `api_key=`), verify and settle go through Privex Labs'
hosted facilitator router at `{api_url}/facilitator`, so routing, analytics and webhooks
work exactly as they do for the TypeScript middleware. Without a key it talks to the
x402.org testnet facilitator directly. See
[python/aetherpay-fastapi](../python/aetherpay-fastapi/README.md).

## Reporting and the dashboard

With an `apiKey`, every verify, settle and failure is sent to `POST /v1/events` in
batches, in the background. This never slows down or blocks a paid request: if Privex Labs
is unreachable, events are retried and then dropped, and your API keeps taking payments.
Call `await aether.flush()` on shutdown to send what is still queued.

Facilitator latency and success data (no payment details) also go to Privex Labs. This
improves the router's network-wide health view, which every project's router can use.

## Going to mainnet

1. Add a facilitator that supports the mainnets you want (for example Coinbase CDP),
   either in `facilitators` or in the dashboard's **Facilitators** page (hosted mode).
2. Switch `networks` to `base`, `arbitrum`, `polygon` or `solana`.
3. Check `payTo` carefully. Settled payments cannot be reversed.

## List your API in the marketplace

Serve your price list at `https://<your-host>/.well-known/x402` (x402 v2 manifest: `name` and
`endpoints[]` with `path`, `method` and `accepts[]`), then add the host under **Developer →
Marketplace listing** in your desk. Endpoints that take USDC with the `exact` scheme on Base,
Arbitrum or Ethereum are listed on `/services`, in `GET /v1/public/services` and
in the MCP `x402_services` tool. The manifest is re-read every hour; a listing that stops
answering is marked broken and hidden until it answers again. Payments go straight to your
`payTo`; Privex Labs takes no cut. Free projects can list one API, Pro projects 20.

## Back your API with a bond

Listed APIs can post a USDC bond on Base behind a promise (uptime, p95 response time, error
rate, valid format) and get the bonded badge in the marketplace, the MCP tools and the x402
manifest. Buyers are paid from the bond when an epoch breaks the promise. Add
`@bonded/x402-seller` after your payment middleware so every paid call produces a signed
receipt. See [Bonded API Guarantees](guarantees.md).
