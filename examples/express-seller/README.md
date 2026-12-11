# Express seller

An Express API that charges per call in USDC over x402.

| Route                  | Price |
| ---------------------- | ----- |
| `GET /forecast?city=…` | $0.01 |
| `POST /summarize`      | $0.05 |
| `GET /health`          | free  |

```bash
PAY_TO=0xYourAddress pnpm start
```

The server runs on port 3001. Without `AETHERPAY_SERVER_KEY` it runs standalone against
the x402.org testnet facilitator. With a key (and `AETHERPAY_API_URL`), payments appear in
the dashboard and trigger webhooks.

| Variable                                    |                                                              |
| ------------------------------------------- | ------------------------------------------------------------ |
| `PAY_TO`                                    | Receiving EVM address (required)                             |
| `NETWORKS`                                  | Comma-separated slugs or CAIP-2 ids (default `base-sepolia`) |
| `AETHERPAY_SERVER_KEY`, `AETHERPAY_API_URL` | Optional: report to AetherPay                                |
| `PORT`                                      | Default 3001                                                 |

Try it unpaid (expect `402` with a `PAYMENT-REQUIRED` header):

```bash
curl -i localhost:3001/forecast
```

Then pay with [basic-agent](../basic-agent/README.md).
