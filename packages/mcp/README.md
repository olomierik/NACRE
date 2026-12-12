# aetherpay-mcp

MCP server for [Privex Labs](../../docs/vaults.md) vaults. It gives an AI agent running in
Claude Code, Cursor or Codex tools to check its vaults, quote markets and place orders.
Every rule is enforced by the Privex Labs API, so the model cannot get around a sealed vault.

No install: use the hosted server (public tools without a key, agent tools with one).

```
claude mcp add --transport http privex https://api.ericacfo.com/mcp   --header "Authorization: Bearer ap_ak_…"
```

Local, for the `pay` tool (it needs the agent wallet key, which never leaves your machine):

```
claude mcp add privex --env AETHERPAY_AGENT_KEY=ap_ak_… -- npx aetherpay-mcp
```

| Variable               |                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------- |
| `AETHERPAY_AGENT_KEY`  | Agent API key from the dashboard (never printed); without it, public tools only |
| `AETHERPAY_API_URL`    | API base URL, default `https://api.ericacfo.com` (https only)                   |
| `AETHERPAY_WALLET_KEY` | Optional: the agent wallet's private key. Turns on `pay`; stays in this process |

Public tools: `live_prices`, `backtest`, `x402_services`. Agent tools: `budget`, `vaults_list`, `vault_status`, `markets_list`, `market_quote`,
`order_preview`, `order_place`, `order_confirm`, `orders_pending`, and `pay` when a wallet
key is set: it fetches an https URL and, on 402 Payment Required, has the Privex Labs API check
the payment against the agent's policies and sealed vault before signing it locally. Orders carry an idempotency key, so a
retried call never places a second order. PAPER vaults trade paper money at live Chainlink
prices. In a LIVE vault, `order_place` returns Uniswap transactions for the vault wallet to
sign; the agent sends them, then calls `order_confirm` with the swap hash, and the fill is
recorded once Privex Labs has checked it on chain.
