# aetherpay-fastapi

FastAPI middleware for selling API calls over [x402](https://x402.org), paid in USDC on
Base, Arbitrum, Polygon or Solana. It wraps the official `x402` Python SDK and adds
AetherPay's hosted facilitator router, analytics and webhooks.

```bash
pip install -e .            # EVM chains
```

```bash
pip install -e ".[svm]"     # also Solana
```

```python
from fastapi import FastAPI
from aetherpay import AetherPay, Route

app = FastAPI()
aether = AetherPay(pay_to_evm="0xYourAddress", networks=["base", "arbitrum"])
aether.install(app, {
    "GET /forecast": Route(price="$0.01", description="Three-day forecast"),
    "GET /premium/*": "$0.25",   # a bare price works too
})
```

Requests without a payment get `402` with a `PAYMENT-REQUIRED` header. Paid requests are
verified, your handler runs, and the payment is settled before the response is sent.

## Configuration

| Argument | Default | |
|---|---|---|
| `pay_to_evm`, `pay_to_svm` | — | Receiving addresses. Each configured network needs one for its chain family. |
| `networks` | `["base-sepolia"]` | Slugs (`base`, `arbitrum`, `polygon`, `solana`, plus their testnets) or CAIP-2 ids. |
| `api_key` | `$AETHERPAY_SERVER_KEY` | Project server key (`ap_sk_…`). |
| `api_url` | `$AETHERPAY_API_URL` or `https://api.aetherpay.dev` | Must be HTTPS, except on localhost. |
| `facilitator_url` | `https://x402.org/facilitator` | Used when there's no `api_key`. |
| `timeout_seconds` | `30` | Facilitator HTTP timeout. |

`Route` takes `price`, plus optional `description`, `mime_type`, `networks`, `pay_to` and
`max_timeout_seconds`.

**With an `api_key`**, verify, settle and supported calls go to `{api_url}/facilitator`
with `Authorization: Bearer <key>`. AetherPay picks the facilitator with its Smart
Router (fee, success rate, latency), records each payment and triggers webhooks.
**Without a key**, the middleware talks to `facilitator_url` directly.

## Development

```bash
pip install -e ".[dev,svm]"
```

```bash
ruff check . && ruff format --check . && mypy src && pytest
```

The tests use a mock facilitator, and one of them makes a real signed EIP-3009 payment
with a throwaway key, so no network access is needed.
