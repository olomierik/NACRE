# aetherpay-mcp

MCP server for [Privex Labs](../../docs/guarantees.md). It gives an AI agent running in
Claude Code, Cursor or Codex tools to check whether an x402 API is bonded, read its
reliability, claim payouts from broken guarantees, and spend inside its sealed
[vault](../../docs/vaults.md). Every spending rule is enforced by the Privex Labs API, so the
model cannot get around a sealed vault.

No install: use the hosted server (public tools without a key, agent tools with one).

```
claude mcp add --transport http privex https://api.privex.world/mcp   --header "Authorization: Bearer ap_ak_…"
```

Local, for the `pay` tool (it needs the agent wallet key, which never leaves your machine):

```
claude mcp add privex --env AETHERPAY_AGENT_KEY=ap_ak_… -- npx aetherpay-mcp
```

| Variable               |                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------- |
| `AETHERPAY_AGENT_KEY`  | Agent API key from the dashboard (never printed); without it, public tools only |
| `AETHERPAY_API_URL`    | API base URL, default `https://api.privex.world` (https only)                   |
| `AETHERPAY_WALLET_KEY` | Optional: the agent wallet's private key. Turns on `pay`; stays in this process |

Public tools (no key): `guarantee_lookup` (is this endpoint bonded, by how much, on what
terms), `reliability_score` (uptime, p95 and payouts over 7, 30 or 90 days),
`claim_status` (what a wallet is owed), `claim_payout` (the claim calls, or relay them) and
`x402_services`. Agent tools: `budget`, `vaults_list`, `vault_status`, and `pay` when a
wallet key is set: it fetches an https URL and, on 402 Payment Required, has the Privex Labs
API check the payment against the agent's policies and sealed vault before signing it
locally.
