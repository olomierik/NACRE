# Vaults

A vault is a set of rules for one agent, **sealed** for a fixed time (1 hour to 30 days).
While sealed, the rules are enforced by the API on every request and can only be made
stricter, by anyone: the agent, a leaked key, or the project owner. When the seal ends the
vault is over; create a new one to continue.

Every vault starts as a **draft**: edit freely, replay history, then seal.

## Spending vaults

The agent's payments (`POST /v1/agent/authorize`) run through the sealed vault after the
project and agent policies. The rules are an ordinary [policy](policies.md) plus:

| Rule            | Meaning                                                                |
| --------------- | ---------------------------------------------------------------------- |
| `approvalAbove` | Payments above this USD amount need a person's approval                |
| `limits.total`  | Counted from the moment of sealing, not from the agent's first payment |

Only one sealed spending vault per agent at a time.

**Approvals.** A payment above `approvalAbove` is denied with `code: "APPROVAL_REQUIRED"`
and an `approvalId`. It appears on the dashboard's Approvals page. Once approved, the agent
retries the _same_ request (same URL, recipient, network, asset and amount) within one
hour; the approval is used once. Requests not decided within 24 hours expire.

**Replay.** A draft spending vault shows the agent's last 30 days of payments replayed
against its rules: what would have gone through, waited for approval, or been blocked.

## Trading vaults (paper)

A trading vault is a simulated account (paper balance in USD) that trades at **live
Chainlink prices**. Buying is possible only while sealed. The account (cash, positions,
P&L, losing streak) is never stored: it is rebuilt from the vault's filled orders.

| Rule                   | Meaning                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------- |
| `maxSessionLoss`       | Realized loss plus open losses at live prices. Reaching it **halts** buying until the seal ends |
| `maxOrder`             | Largest single buy (USD)                                                                        |
| `maxExposure`          | Total cost of everything held at once                                                           |
| `maxLosingStreak`      | Losing sells in a row before buying stops (0 = off)                                             |
| `maxOrders`            | Buys per session (0 = off)                                                                      |
| `cooldownAfterLossSec` | Wait after a losing sell before the next buy                                                    |
| `maxPriceAgeSec`       | Refuse prices older than this                                                                   |
| `symbols`              | Only these markets (unset = all enabled markets)                                                |
| `agentMaySell`         | Whether the agent may sell; the owner always can                                                |

Checks run in a fixed order and stop at the first failure; every order (filled, refused or
halted) is stored with the full list of checks. The owner's "Sell all" ignores every rule
except "do you hold it" and "is there a price": the exit is never blocked.

### Agent API

All with the agent key (`Authorization: Bearer ap_ak_…`).

```
GET  /v1/agent/vaults                       this agent's vaults and their phase
GET  /v1/agent/vaults/:id                   rules; for trading: cash, positions, P&L, halt
GET  /v1/agent/markets                      enabled markets (stock, crypto)
GET  /v1/agent/markets/:symbol/quote        latest Chainlink price and its age
POST /v1/agent/vaults/:id/orders/preview    run the checks without placing
POST /v1/agent/vaults/:id/orders            place a paper order
     {"side":"buy","symbol":"NVDA","amountUsd":"25","idempotencyKey":"…"}
     {"side":"sell","symbol":"NVDA","all":true}
```

An order answers `status: "filled" | "refused" | "halted"`, with `code`, `reason`, `checks`
and, when filled, `fill: { usd, shares, priceUsd, realizedUsd? }`. Retrying with the same
`idempotencyKey` returns the original result.

### MCP server

`packages/mcp` (`aetherpay-mcp`) exposes the same calls as MCP tools for Claude Code,
Cursor and Codex: `budget`, `vaults_list`, `vault_status`, `markets_list`, `market_quote`,
`order_preview`, `order_place`.

```
claude mcp add aetherpay --env AETHERPAY_AGENT_KEY=ap_ak_… -- npx aetherpay-mcp
```

`AETHERPAY_API_URL` overrides the API (default `https://api.ericacfo.com`).

## Markets and prices

Markets live in the `Market` table (admins can disable or add rows). The seed, in
`packages/core/src/vaults/markets.ts` and the `20261211180000_vaults` migration, was
checked on chain on 2026-12-11:

- **30 Robinhood Chain stock tokens** (chain id 4663): token addresses from
  https://docs.robinhood.com/chain/contracts, feed proxies from
  https://docs.chain.link/data-feeds/price-feeds/addresses?network=robinhood. Each token's
  `symbol()` matches and has 18 decimals; each feed names the same stock with 8 decimals.
  Stock feeds update 24/5 (US market hours), so prices go stale over weekends.
- **17 major coins**: BTC, ETH, LINK and ENA from Robinhood Chain feeds; SOL, XRP, BNB, ADA,
  AVAX, DOT, LTC, UNI, AAVE, NEAR, ATOM, SUI and TON from Arbitrum One feeds
  (https://docs.chain.link/data-feeds/price-feeds/addresses?network=arbitrum), because
  Robinhood Chain has no feed for them. No meme coins.

Prices are read with `latestRoundData()` and cached for 15 seconds. Set `ROBINHOOD_RPC_URL`
and `ARBITRUM_RPC_URL` (API and dashboard) to dedicated RPC endpoints in production: the
public ones are rate-limited.

## Not yet

- Real money. Trading vaults are paper only. Real-money vaults need an on-chain vault
  contract that holds the tokens, enforces the same rules and is independently audited.
- Paying from the MCP server (x402 `pay`) — use the agent SDK for that today.
