# FastAPI seller

A FastAPI service that charges per call, using the
[aetherpay-fastapi](../../python/aetherpay-fastapi/README.md) middleware.

```bash
python -m venv .venv && . .venv/bin/activate
```

```bash
pip install -e ../../python/aetherpay-fastapi uvicorn
```

```bash
PAY_TO=0xYourAddress uvicorn main:app --port 3004
```

| Route            | Price |
| ---------------- | ----- |
| `GET /forecast`  | $0.01 |
| `GET /premium/*` | $0.25 |

With `AETHERPAY_SERVER_KEY` (and `AETHERPAY_API_URL`) set, verify and settle go through
AetherPay's hosted facilitator router. Payments then appear in the dashboard and trigger
webhooks.
