# Basic agent

The smallest paying agent: one `agent.pay(url)` call.

1. Create a throwaway wallet and fund it with Base Sepolia USDC from
   https://faucet.circle.com. The agent doesn't need ETH, because the facilitator pays
   the gas.
2. Start a seller, for example [express-seller](../express-seller/README.md).
3. Run:

```bash
AGENT_PRIVATE_KEY=0x… pnpm start http://localhost:3001/forecast?city=Accra
```

Add `AETHERPAY_AGENT_KEY=ap_ak_…` and `AETHERPAY_API_URL=…` to turn on server-side budgets
and policies and to show payments in the dashboard. Without them, only the local policy
in `src/agent.ts` applies: $0.25 per request, $2 per day, testnet only.

The private key is only used to sign, inside this process. A denied payment exits with
code 2 and prints the policy code, for example `DAILY_LIMIT`.
