# aetherpay-mcp

MCP server for [AetherPay](../../docs/vaults.md) vaults. It gives an AI agent running in
Claude Code, Cursor or Codex tools to check its vaults, quote markets and place orders.
Every rule is enforced by the AetherPay API, so the model cannot get around a sealed vault.

```
claude mcp add aetherpay --env AETHERPAY_AGENT_KEY=ap_ak_… -- npx aetherpay-mcp
```

| Variable              |                                                               |
| --------------------- | ------------------------------------------------------------- |
| `AETHERPAY_AGENT_KEY` | Agent API key from the dashboard (required, never printed)    |
| `AETHERPAY_API_URL`   | API base URL, default `https://api.ericacfo.com` (https only) |

Tools: `budget`, `vaults_list`, `vault_status`, `markets_list`, `market_quote`,
`order_preview`, `order_place`. Orders carry an idempotency key, so a retried call never
places a second order. Trading vaults are paper money at live Chainlink prices.
