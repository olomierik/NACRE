# Smart Facilitator Router

An x402 facilitator verifies payment signatures and submits them on-chain. There are
several facilitators, with different fees, network coverage and reliability.
`SmartFacilitatorRouter` (`@aetherpay/router`) is a drop-in x402 `FacilitatorClient` that
spreads payments across all of them.

## How a facilitator is chosen

For each payment, the router keeps only the facilitators that support the payment's
network and scheme (from their cached `/supported` answer, refreshed every 5 minutes), and
whose circuit breaker is not open. It then scores each candidate (lower is better):

```
score = w_fee · fee_norm + w_latency · latency_norm + w_reliability · (1 − success_rate)
```

- **Fee**: the configured fee for _this_ payment amount (`flatUsd` + `bps`), normalized
  against the most expensive candidate.
- **Latency**: an exponentially weighted moving average (α = 0.2) of recent calls.
- **Success rate**: over the last 50 calls. A facilitator that hasn't been observed yet is
  assumed to be 90% reliable, a prior worth 2 observations, so new facilitators get tried
  without being trusted blindly.

| Strategy             | fee                                           | latency | reliability |
| -------------------- | --------------------------------------------- | ------- | ----------- |
| `balanced` (default) | 0.3                                           | 0.3     | 0.4         |
| `cheapest`           | 0.7                                           | 0.1     | 0.2         |
| `fastest`            | 0.1                                           | 0.7     | 0.2         |
| `reliable`           | 0.1                                           | 0.2     | 0.7         |
| `priority`           | uses the `priority` field only (lowest first) |         |             |

You can also pass custom weights: `strategy: { fee: 0.5, latency: 0.2, reliability: 0.3 }`.

## Failover and safety

- **Verify** falls through to the next candidate when a facilitator errors or times out,
  trying up to 3 facilitators.
- **Settle is sticky.** It goes to the facilitator that verified the payment. Settle is
  only retried on another facilitator when the first one _provably_ refused before
  sending anything (connection refused, DNS failure). Retrying a settle that may have
  reached the chain could submit it twice, so the router doesn't do that.
- **Circuit breaker.** After 3 consecutive failures a facilitator is skipped for 15
  seconds. The pause doubles after each repeated failure, up to 5 minutes, and a single
  trial call (half-open) decides whether it comes back. If every circuit is open, the
  facilitator that reopens soonest is tried rather than failing outright.
- Every decision is logged with its scores, so you can always see why a facilitator was
  picked.

## Configuring facilitators

In-process (seller middleware):

```ts
createAetherPay({
  payTo: '0x…',
  networks: ['base', 'base-sepolia'],
  strategy: 'cheapest',
  facilitators: [
    X402_ORG_FACILITATOR, // testnets, free
    {
      id: 'cdp',
      url: process.env.CDP_FACILITATOR_URL, // from the facilitator's own docs
      headers: async () => ({ Authorization: `Bearer ${await cdpJwt()}` }), // your auth helper
      fee: { flatUsd: '0' },
      networks: ['eip155:8453', 'eip155:84532'],
      timeoutMs: 8000,
    },
  ],
});
```

Any x402 `FacilitatorClient` can be used in place of a URL (`client: …`).

**Hosted.** Add facilitators per project in the dashboard's **Facilitators** page.
Credentials are encrypted at rest with AES-256-GCM. Then use `hosted: true` (TypeScript)
or an `ap_sk_` key (FastAPI). The API's `/facilitator/verify`, `/settle` and `/supported`
endpoints then run the router for that project. The `DEFAULT_FACILITATORS` environment
variable (a JSON array) sets the facilitators used by projects that haven't configured any.

## Network-wide health

Routers report anonymous observations (facilitator id, operation, network, ok, latency) to
Privex Labs. `GET /v1/facilitators/stats` and the dashboard's Facilitators page show success
rate and average and p95 latency for each facilitator and network over the last hour, across all
projects.
