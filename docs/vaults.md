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

## Trading vaults

A trading vault runs in **PAPER** mode (a simulated USD balance that trades at **live
Chainlink prices**) or **LIVE** mode (real swaps, see below). Buying is possible only while sealed. The account (cash, positions,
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
POST /v1/agent/vaults/:id/orders            place an order (PAPER fills; LIVE returns a swap to sign)
POST /v1/agent/vaults/:id/orders/:orderId/confirm   LIVE: report the swap's tx hash
GET  /v1/agent/vaults/:id/orders/pending    LIVE: swaps waiting for a signature
     {"side":"buy","symbol":"NVDA","amountUsd":"25","idempotencyKey":"…"}
     {"side":"sell","symbol":"NVDA","all":true}
```

An order answers `status: "filled" | "refused" | "halted" | "awaiting_signature"`, with `code`, `reason`, `checks`
and, when filled, `fill: { usd, shares, priceUsd, realizedUsd? }`. Retrying with the same
`idempotencyKey` returns the original result.

### LIVE mode (real swaps, agent-signed)

The owner can switch a trading vault to LIVE on its page: enter the agent's wallet on
Arbitrum One and a USDC budget (the wallet must hold at least that much USDC; the rules
apply to that budget). Then:

1. The agent places an order as usual. If the sealed rules pass, the order answers
   `status: "awaiting_signature"` with `live.transactions`: an ERC-20 approval of exactly the
   order's amount (only if needed) and a Uniswap v3 swap through SwapRouter02, bound to a
   5-minute deadline, paying the vault wallet, with a minimum output 0.5% under the quote.
   Swaps whose pool price is more than 2% from the Chainlink price are refused.
2. The agent signs and sends those transactions from the vault wallet.
3. The agent confirms: `POST /v1/agent/vaults/:id/orders/:orderId/confirm {"txHash":"0x…"}`.
   The API checks the mined transaction came from the vault wallet, called the router with
   exactly the built calldata and succeeded, then records the fill from the token transfers
   it actually made.

One swap can be pending at a time. `GET /v1/agent/vaults/:id/orders/pending` lists swaps
waiting for a signature. The owner can also sign a
pending swap on the vault page if their connected browser wallet is the vault wallet.
LIVE markets on Arbitrum One: BTC (WBTC), ETH (WETH), LINK, UNI and AAVE, against native USDC.
LIVE stock tokens on Robinhood Chain (4663): TSLA, NVDA, AAPL, MSFT, GOOGL, AMZN, META, PLTR and
COIN, against USDG (Uniswap v3 there; checked on chain 2026-12-12: the router and quoter name
the documented factory, USDG has 6 decimals, and each stock has a USDG pool quoting within
0.6% of Chainlink, COIN 1.9%). The agent wallet is the same address on both chains and needs
the dollar token and a little ETH for gas on each. Robinhood stock tokens are not offered to
US persons. Other markets stay refused in LIVE. Privex Labs never holds keys or funds; switching back to PAPER stops new
swaps immediately and leaves bought tokens in the wallet. Contract addresses and sources are
in `packages/db/src/live.ts`; each was checked on Arbitrum One on 2026-12-11 (router and
quoter name the documented factory and WETH, token symbols and decimals match, and every
market has a USDC pool that quotes near the Chainlink price).

Without a vault contract the limits bind orders that go through Privex Labs; the agent wallet
itself can still do anything with its funds.

### On-chain vault contract (unaudited)

`packages/contracts/contracts/AetherVault.sol` (Solidity 0.8.28, OpenZeppelin 5.6.1) is an
optional per-vault contract. The owner deploys it from their own browser wallet on the vault
page, one per chain (Arbitrum for crypto, Robinhood Chain for stocks), and funds it with the
dollar token instead of funding the agent wallet. It enforces on chain, for every transaction:

- only the agent (or the owner) may call `swap`; the agent can never withdraw;
- only the dollar token against owner-listed tokens, on that chain's Uniswap SwapRouter02,
  with the output always paid back to the contract and the router approval reset to zero;
- a fill no worse than the Chainlink price minus the slippage limit (at most 10%), with a
  freshness limit per feed; the agent's `minOut` can only tighten it;
- a cap per buy, a cap on everything held (valued at Chainlink), a daily volume cap, and
  the vault's "agent may sell" rule;
- a daily loss limit (v2): agent buys stop once the vault (cash plus tokens at Chainlink) is
  a set percentage below its value at the first agent swap of the UTC day; sells stay allowed
  so the agent can cut risk, and an owner withdrawal lowers the day's baseline instead of
  counting as a loss;
- a seal (v2): until `sealedUntil` the limits and markets can only get stricter (lower caps,
  less slippage, a loss limit switched on or tightened, markets switched off). The vault page
  writes the vault's own seal end into the contract. Withdrawing is never blocked;
- an optional swap fee (v2), fixed at deployment and at most 0.30% (`FEE_CAP_BPS`): taken on
  top of an agent buy or out of an agent sell's proceeds, after the oracle floor check, and
  paid to Privex Labs' treasury. Owner swaps pay none. Vaults deployed from the desk use 0.10%
  when the treasury address is configured, and none otherwise;
- the owner (or the agent) can pause; only the owner resumes, changes the agent, the limits
  and the markets (within the seal), and withdraws, at any time, even while paused.

The vault page fills the limits from the vault's rules. Privex Labs checks a registered
deployment on chain before using it: the creation code must be exactly the compiled
contract, on that chain's router and dollar token, with the LIVE wallet as its agent. Then
LIVE orders on that chain are built as `swap` calls to the contract, the fill is read from
the contract's token transfers, and its balance counts as the LIVE cash on that chain.

**Not audited.** It has unit tests (`pnpm --filter @aetherpay/contracts test`) but no
independent security review; deposit only what you can afford to lose until it has one.
Known limits: the dollar token is assumed to be worth $1; a stock split changes a stock
token's multiplier, which the Chainlink feed already includes; fee-on-transfer tokens are not
supported. Chainlink feeds for the contract are on its own chain: Arbitrum ETH, BTC, LINK,
UNI and AAVE standard proxies from Chainlink's feed directory, and the Robinhood Chain stock
feeds.

### Backtests

`/backtest` (public) and `GET /v1/public/backtest?symbol=BTC&strategy=sma_cross&feeBps=10`
test any strategy on about six months of the market's actual Chainlink rounds: signal at a
close, trade at the next price, fees on both sides, results against buy-and-hold. Past
results do not predict future ones. The page also shows a **walk-forward check**: for each
market, the active strategy with the best return on the first half of its history (by time) is
picked, then scored only on the second half, which it never saw. Each market opens on that pick.
Markets with under two weeks of unseen data are left out.

### MCP server

Remote (nothing to install), Streamable HTTP at `https://api.privex.world/mcp`. Without a key it
offers the public tools: `live_prices`, `backtest` and `x402_services` (real pay-per-call APIs,
read from each provider's `/.well-known/x402` manifest and filtered to USDC on networks agents
pay on). With `Authorization: Bearer <agent key>` it adds the agent tools below. It never signs:
LIVE orders come back as transactions for the agent's own wallet.

```
claude mcp add --transport http privex https://api.privex.world/mcp   --header "Authorization: Bearer ap_ak_…"
```

Local: `packages/mcp` (`aetherpay-mcp`) exposes the same calls as MCP tools for Claude Code,
Cursor and Codex: `budget`, `vaults_list`, `vault_status`, `markets_list`, `market_quote`,
`order_preview`, `order_place`, for LIVE vaults `order_confirm` and `orders_pending`, and
`pay` (x402, checked by the API before the local wallet signs) when `AETHERPAY_WALLET_KEY` is set.

```
claude mcp add privex --env AETHERPAY_AGENT_KEY=ap_ak_… -- npx aetherpay-mcp
```

`AETHERPAY_API_URL` overrides the API (default `https://api.privex.world`).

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

Prices are read with `latestRoundData()` and cached for 15 seconds. Without
`ROBINHOOD_RPC_URL` / `ARBITRUM_RPC_URL`, reads go to free keyless endpoints with automatic
failover, chosen by a benchmark on 2026-12-11 (median of 5 calls, and JSON-RPC batch support,
which the history reads need):

| Chain     | Primary                                  | Fallback                              |
| --------- | ---------------------------------------- | ------------------------------------- |
| Arbitrum  | arbitrum-one-rpc.publicnode.com (216 ms) | arb1.arbitrum.io/rpc (283 ms)         |
| Robinhood | rpc.mainnet.chain.robinhood.com (299 ms) | robinhood-rpc.publicnode.com (600 ms) |

dRPC's free tier rejected batches and Ankr now requires a key. For production volume, a
keyed endpoint (Alchemy, QuickNode, Chainstack all support Robinhood Chain) goes in the env
vars and is tried first.

## Not yet

- An independent audit of the vault contract.
- LIVE for the other stock tokens (no Uniswap pool deep enough on Robinhood Chain yet).
