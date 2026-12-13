# Vaults (sealed spending limits)

A vault is a set of spending rules for one agent, **sealed** for a fixed time (1 hour to 30 days).
While sealed, the rules are enforced by the API on every request and can only be made
stricter, by anyone: the agent, a leaked key, or the project owner. When the seal ends the
vault is over; create a new one to continue.

Every vault starts as a **draft**: edit freely, replay history, then seal.

## Spending vaults

The agent's payments (`POST /v1/agent/authorize`) run through the sealed vault after the
project and agent policies. The rules are an ordinary [policy](policies.md) plus:

| Rule            | Meaning                                                                                 |
| --------------- | --------------------------------------------------------------------------------------- |
| `approvalAbove` | Payments above this USD amount need a person's approval                                 |
| `limits.total`  | Counted from the moment of sealing, not from the agent's first payment                  |
| `requireBond`   | Only pay [bonded APIs](guarantees.md), optionally with a minimum bond and 30-day uptime |

Only one sealed spending vault per agent at a time.

**Approvals.** A payment above `approvalAbove` is denied with `code: "APPROVAL_REQUIRED"`
and an `approvalId`. It appears on the dashboard's Approvals page. Once approved, the agent
retries the _same_ request (same URL, recipient, network, asset and amount) within one
hour; the approval is used once. Requests not decided within 24 hours expire.

**Bonded APIs only.** While a vault with `requireBond` is sealed, removing the rule or
lowering its minimum bond or uptime counts as loosening and is refused, like raising a
limit.

**Replay.** A draft spending vault shows the agent's last 30 days of payments replayed
against its rules: what would have gone through, waited for approval, or been blocked.
The replay does not look up bonds, so `requireBond` is not reflected in it.

Coin and stock trading vaults were removed (migration `20261213090000_bonded_guarantees`
deletes trade vaults, their orders and the market list). Spend vaults pair with
[Bonded API Guarantees](guarantees.md): limits cap what an agent spends, bonds refund bad calls.

## Agent API

All with the agent key (`Authorization: Bearer ap_ak_…`).

```
GET  /v1/agent/vaults          this agent's vaults and their phase
GET  /v1/agent/vaults/:id      rules, phase and seal end
POST /v1/agent/authorize       check a payment against policies and the sealed vault
```

## MCP server

Remote (nothing to install), Streamable HTTP at `https://api.privex.world/mcp`. Without a key it
offers the public tools: `guarantee_lookup`, `reliability_score`, `claim_status`,
`claim_payout` and `x402_services` (real pay-per-call APIs, read from each provider's
`/.well-known/x402` manifest, with their bond when they have one). With
`Authorization: Bearer <agent key>` it adds `budget`, `vaults_list` and `vault_status`.

```
claude mcp add --transport http privex https://api.privex.world/mcp --header "Authorization: Bearer ap_ak_…"
```

Local: `packages/mcp` (`aetherpay-mcp`) adds `pay` (x402, checked by the API against the
sealed vault before the local wallet signs) when `AETHERPAY_WALLET_KEY` is set.

```
claude mcp add privex --env AETHERPAY_AGENT_KEY=ap_ak_… -- npx aetherpay-mcp
```

`AETHERPAY_API_URL` overrides the API (default `https://api.privex.world`).
