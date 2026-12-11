# Webhooks

Add an endpoint in the dashboard's **Webhooks** page and pick the events you want. Its
signing secret (`whsec_…`) is shown once.

## Events

| Type                             | When                                                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `payment.authorized`             | The API approved an agent payment (before signing).                                                                  |
| `payment.denied`                 | A policy, budget or the pause switch refused an agent payment. `data.code` and `data.reason` say why.                |
| `payment.settled`                | A payment settled on-chain. Sent for agent payments and seller-reported payments. `data.transaction` holds the hash. |
| `payment.failed`                 | Verification or settlement failed, or the paid request errored.                                                      |
| `agent.paused` / `agent.resumed` | An agent was paused or resumed from the dashboard.                                                                   |
| `webhook.test`                   | Sent by the **Send test event** button.                                                                              |

```json
{
  "id": "evt_…",
  "type": "payment.settled",
  "createdAt": "2026-12-11T09:30:12.004Z",
  "projectId": "…",
  "data": {
    "paymentId": "…",
    "direction": "outbound",
    "agentId": "…",
    "agentName": "research-bot",
    "url": "https://api.example.com/forecast",
    "network": "eip155:8453",
    "asset": "0x8335…2913",
    "payTo": "0x…",
    "payer": "0x…",
    "amount": "10000",
    "amountUsd": "0.01",
    "transaction": "0x…",
    "errorReason": null
  }
}
```

`direction` is `outbound` for payments made by your agents and `inbound` for payments
your paid API received (reported by the seller middleware). Inbound events have no agent
fields.

## Delivery

- `POST` with `Content-Type: application/json`, plus the headers `AetherPay-Event-Id`,
  `AetherPay-Event-Type` and `AetherPay-Signature`.
- Any 2xx response counts as delivered. Anything else, a timeout (10 s) or a connection
  error is retried after 10 s, 1 min, 5 min, 30 min, 2 h, 6 h, 12 h and 24 h, then marked
  failed. You can resend any delivery from the dashboard.
- Delivery is **at least once**. Deduplicate on `AetherPay-Event-Id`.
- Redirects are not followed. In production, URLs must be HTTPS and must not resolve to
  private, loopback or link-local addresses (checked at connect time, so DNS rebinding
  can't get around it).

## Verifying signatures

`AetherPay-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`

During secret rotation the header can hold several `v1=` values. Accept the request if any
of them matches. Always verify against the **raw** request body, before parsing the JSON.

### Node

```ts
import { verifyWebhook } from '@aetherpay/core';

app.post('/hooks/aetherpay', express.raw({ type: 'application/json' }), (req, res) => {
  const raw = req.body.toString('utf8');
  if (
    !verifyWebhook(process.env.AETHERPAY_WEBHOOK_SECRET!, raw, req.header('AetherPay-Signature'))
  ) {
    return res.status(400).end();
  }
  const event = JSON.parse(raw);
  // handle event.type …
  res.status(204).end();
});
```

`verifyWebhook` compares in constant time and rejects signatures older than 5 minutes
(`toleranceSeconds` to change it).

### Python

```python
import hashlib, hmac, time

def verify(secret: str, raw: bytes, header: str, tolerance: int = 300) -> bool:
    parts = [p.split("=", 1) for p in header.split(",") if "=" in p]
    t = next((v for k, v in parts if k.strip() == "t"), None)
    if t is None or not t.isdigit() or abs(time.time() - int(t)) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{t}.".encode() + raw, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(v.strip(), expected) for k, v in parts if k.strip() == "v1")
```
