# Getting started

This guide takes you from zero to an agent paying a real (testnet) x402 endpoint. You
need about ten minutes and a wallet with a little Base Sepolia USDC.

## 1. Run Privex Labs

Follow the quick start in the [README](../README.md). You will have:

- the dashboard on http://localhost:3000
- the API on http://localhost:4000

## 2. Create a project and keys

In the dashboard, create a project, then open **API keys**:

- Create a **server key** (`ap_sk_…`). Your paid API uses it to report payments and
  to use the hosted facilitator router.
- Open **Agents**, create an agent, give it a daily budget, and create an **agent key**
  (`ap_ak_…`) for it.

Keys are shown once. Privex Labs stores only a SHA-256 hash.

## 3. Sell something

```bash
cd examples/express-seller
```

```bash
PAY_TO=0xYourReceivingAddress AETHERPAY_SERVER_KEY=ap_sk_… AETHERPAY_API_URL=http://localhost:4000 pnpm start
```

Check that unpaid requests are refused:

```bash
curl -i http://localhost:3001/forecast
```

You get `402 Payment Required` and a `PAYMENT-REQUIRED` header. It holds the base64 JSON
that x402 clients read: price (`amount: "10000"`, which is $0.01 in USDC's 6 decimals),
asset, network and `payTo`.

## 4. Buy it with an agent

Get testnet USDC for a throwaway wallet from https://faucet.circle.com (Base Sepolia).
Then:

```bash
cd examples/basic-agent
```

```bash
AGENT_PRIVATE_KEY=0x… AETHERPAY_AGENT_KEY=ap_ak_… AETHERPAY_API_URL=http://localhost:4000 pnpm start http://localhost:3001/forecast
```

`agent.pay()` does the following:

1. Requests the URL and gets the 402.
2. Picks a payment option the wallet supports (`preferredNetworks` first).
3. Checks the local policy (`perRequest`, `daily`, `testnetOnly`).
4. Asks the Privex Labs API to authorize the payment. The server checks the agent's
   status, budgets and every policy that applies.
5. Signs an EIP-3009 USDC authorization locally and retries with `PAYMENT-SIGNATURE`.
6. Reports the outcome (settled or failed, plus the transaction hash) back to the API.

The payment shows up in **Transactions** within a couple of seconds. You don't need to
reload the page.

## 5. Add a policy in plain English

Open **Policies** and type:

> Max 50 cents per request and $3 a day. Only pay api.example.com and localhost. Testnet only.

Click **Compile**, check the rules it produced, and save. The next payment that breaks a
rule is refused before the agent signs, and the denial and its reason show up in the feed.

## Next

- [Selling](sellers.md): Hono, Next.js, FastAPI, per-route networks, Solana.
- [Agents](agents.md): every option of `createAgent`, error handling, receipts.
- [Webhooks](webhooks.md): receive `payment.settled` in your backend.
