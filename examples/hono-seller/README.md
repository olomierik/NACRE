# Hono seller (Base + Solana)

A Hono API that accepts USDC on Base Sepolia and Solana devnet. It shows per-chain
`payTo` addresses and per-route network overrides.

```bash
PAY_TO_EVM=0x… PAY_TO_SOLANA=… pnpm start
```

It runs on port 3002. Set one or both addresses. `AETHERPAY_SERVER_KEY` and
`AETHERPAY_API_URL` are optional and report payments to AetherPay.

| Route                | Price  | Networks                 |
| -------------------- | ------ | ------------------------ |
| `GET /joke`          | $0.005 | every configured network |
| `GET /quote/:symbol` | $0.02  | Base Sepolia only        |
