# Bonded API Guarantees

x402 payments are final: an agent that pays for a call that fails, times out or returns
garbage has no way to get the money back. Bonded API Guarantees fixes that for the APIs that
opt in. A provider backs a promise about its endpoint with a **USDC bond on Base**. Monitors
and signed receipts measure every hourly **epoch**. When an epoch breaks the promise, the
buyers who paid during it are paid a multiple of what they spent, straight from the bond.

Spend vaults and guarantees go together: **limits cap what an agent spends, bonds refund bad
calls.**

> The contracts are **unaudited**. The pilot runs on **Base Sepolia** with test USDC. Fees
> are off during the pilot.

## The promise

A guarantee covers one paid endpoint (`METHOD https://host/path`) and states:

| Term                | Range                  | Meaning                                                                 |
| ------------------- | ---------------------- | ----------------------------------------------------------------------- |
| Uptime              | 90% to 99.99%          | Allowed down minutes per 30-day period (99.9% allows 43)                |
| p95 response time   | 50 ms to 60 s          | 95th percentile of response time in each epoch                          |
| Max error rate      | 0% to 50%              | Share of calls answered with 5xx or a timeout                           |
| Max invalid format  | 0% to 50%              | Share of successful calls whose body fails the declared response format |
| Payout multiple (k) | 1 to 100               | A buyer receives k × what it spent in broken minutes                    |
| Epoch cap           | above $0               | The most one epoch can pay out in total                                 |
| Minimum bond        | at least one epoch cap | Below it the guarantee is **under-bonded** and loses the bonded badge   |
| Epoch length        | 1 h (default) to 24 h  | Must divide a day evenly; fixed for the life of the guarantee           |

Terms are locked per epoch. A change takes effect from the next epoch, on chain and here.

## How an epoch is measured

- **Monitors** in at least two regions call the free health endpoint every minute, and the
  paid endpoint every 10 minutes (a real paid call, so payment and response are tested end
  to end). Each probe is signed by the monitor's key.
- A minute is **down** only when monitors in at least 2 of 3 regions (or all, with fewer
  regions) saw it fail. One region's network trouble does not count against the provider.
- **Receipts** count the money. The seller SDK signs a receipt for every paid call (payment
  transaction, request hash, status, latency, response hash); the buyer SDK countersigns it
  and sends it in. A receipt is accepted only with a real USDC transfer on Base from the
  buyer to the provider of at least the amount, once per payment, while its epoch is open.
- Minutes inside **maintenance** announced on chain at least 24 hours ahead (at most 4 hours
  per 30 days) are not counted as down.

At the end of the epoch (plus 10 minutes for late reports) the API computes the result:
down minutes, p95, error and format rates, and which promises broke (`uptime`, `latency`,
`errors`, `format`). Uptime breaks only once the month's allowance is used up _and_ the epoch
itself had down minutes.

## Payouts

For each buyer in a broken epoch:

```
payout = min( k × spend in broken minutes,
              epoch cap × buyer's share of broken-minute spend,
              20% of the epoch cap )
```

Spend in broken minutes is the sum of the buyer's receipts whose call fell in a down minute
(for uptime) or anywhere in the epoch (for latency, error and format breaks). No buyer can
take more than 20% of a cap, so one wallet cannot drain a bond. The payouts form a Merkle
tree (OpenZeppelin double-hashed leaves of `abi.encode(guaranteeId, epoch, buyer, amount)`).

### Settlement timeline

1. **Root.** Monitors fetch the epoch's inputs, recompute the result themselves, check that
   their own probes are in it unchanged, and sign the root with EIP-712
   (`BondedSettlement` v1, `EpochRoot(guaranteeId, epoch, root, total, coveredVolume)`).
   With signatures from at least two thirds of active monitors the relayer submits it to
   `Settlement`, which reserves the total from the bond. Epochs with nothing to pay are
   finalized off chain at once.
2. **Challenge window, 24 hours.** The provider can dispute the result (below).
3. **Final.** Anyone can claim for a buyer with its Merkle proof for **90 days**; the USDC
   always goes to the buyer's own wallet. Unclaimed amounts return to the bond.

Buyers check `GET /v1/payouts/:address`, the `/payouts` page, or the `claim_status` MCP
tool, and claim with `claim_payout`, `POST /v1/payouts/:address/claim` (calls to send from
any wallet, or `{"relay": true}` to let the relayer pay the gas), or the payouts page.

### Disputes

During the 24-hour window the provider pays a **$25** USDC fee and raises a dispute with the
hash of its evidence (logs, proof of maintenance). The epoch's payouts are held while an
arbitrator multisig decides within **72 hours**:

- **Upheld**: the fee is refunded and the epoch is voided (no payouts).
- **Rejected**: the fee goes to the treasury and the payouts go ahead.
- **No decision in time**: the results stand and the fee is refunded.

Monitors that signed a root shown to be wrong can be removed and lose their stake.

## Anti-abuse rules (version 1)

- The provider's own wallets cannot be buyers of their guarantee.
- One receipt per payment transaction, checked against the USDC transfer on chain.
- Receipts for a closed epoch are refused; so are calls dated in the future.
- No buyer receives more than 20% of an epoch cap.
- Bond withdrawals wait 14 days and are frozen while any claim on the guarantee is open.
- Pausing a guarantee takes effect from the next epoch, so a provider cannot pause to escape
  an epoch that is going badly.

## For providers

1. In your desk, open **Guarantees**, save a provider profile with the **bond owner wallet**,
   and save a draft guarantee with its terms.
2. **Register on Base** from the bond owner wallet (`GuaranteeRegistry.register`). The
   dashboard checks the registered terms against the draft and links them.
3. **Post the bond**: approve USDC, then `BondVault.deposit`. The bonded badge appears once
   the bond reaches the minimum.
4. Add the seller SDK so paid calls produce receipts and monitors have a health endpoint:

```ts
import { createBondedSeller } from '@bonded/x402-seller';
import { bondedHono } from '@bonded/x402-seller/hono';

const seller = createBondedSeller({
  guaranteeId: 1n, // the on-chain id
  signer: process.env.BONDED_SIGNER_KEY, // the receipt key registered with the guarantee
  registry: '0x…', // GuaranteeRegistry
  chainId: 84532,
  responseSchema: { type: 'object', required: ['forecast'] }, // optional format check
});
app.use('*', bondedHono(seller)); // after the x402 payment middleware
```

Adapters: `@bonded/x402-seller/hono`, `@bonded/x402-seller/express` (`bondedExpress`; give it
`req.rawBody` for an exact request hash), Fastify (`registerBonded`), and plain fetch handlers
(`withBondedReceipts`). `seller.withGuarantee(manifest)` adds the guarantee block to your
`/.well-known/x402` manifest so agents see the bond before paying.

The signing key only signs receipts; it is separate from the bond owner and can be rotated
with `GuaranteeRegistry.setSigner`.

## For buyers and agents

```ts
import { createBondedClient } from '@bonded/x402-client';

const bonded = createBondedClient({ account, fetch: paidFetch }); // paidFetch pays x402
const g = await bonded.checkGuarantee('https://api.example.com/v1/forecast');
if (g?.bonded) {
  const res = await bonded.fetch('https://api.example.com/v1/forecast');
}
await bonded.close(); // flushes queued receipts
```

The client adds `X-Bonded-Request-Hash`, countersigns the provider's `X-Bonded-Receipt`
when it matches the payment, request and status (otherwise it signs a one-sided receipt),
and uploads receipts in batches of 50 every 10 seconds. Receipts are EIP-712 typed data
(`BondedReceipts` v1, verifying contract: the registry).

To make "bonded only" a hard rule rather than a habit, add `requireBond` to the agent's
[policy](policies.md) or sealed [spending vault](vaults.md). Privex then refuses any
payment to an endpoint without an active bond (`NOT_BONDED`), with a bond under
`minBondUsd` (`BOND_TOO_SMALL`), or with 30-day uptime under `minUptimePct`
(`UPTIME_TOO_LOW`). The vault caps what the agent spends; the bond pays back what goes wrong.

Agents without the SDK can use the MCP server: `guarantee_lookup`, `reliability_score`,
`claim_status` and `claim_payout`, no key needed.

```
claude mcp add --transport http privex https://api.privex.world/mcp
```

## REST API

Public, no key:

```
GET  /v1/guarantees?url=https://api.example.com/v1/x   guarantees (filter by endpoint) and contract addresses
GET  /v1/guarantees/:id                                one guarantee (cuid or on-chain id)
GET  /v1/guarantees/:id/reliability?range=30d          7d | 30d | 90d: summary and every epoch
GET  /v1/payouts/:buyerAddress                         claimable, pending and claimed payouts
POST /v1/payouts/:buyerAddress/claim                   {"relay": false} → Settlement.claim calls
POST /v1/receipts                                      {"receipts": [...]} from buyer SDKs
```

Provider, with a server key from the same project:

```
POST /v1/guarantees/:id/link          {"txHash"}: link an on-chain registration
POST /v1/guarantees/:id/maintenance   {"startsAt","endsAt"} → announceMaintenance call
POST /v1/disputes                     {"guaranteeId","epoch","reason","evidence"|"evidenceHash","evidenceUrl"?}
                                      → USDC approve + DisputeCourt.raise calls
```

Monitors use signed requests (`X-Monitor-Address`, `X-Monitor-Time`,
`X-Monitor-Signature` over `bonded-monitor:v1:METHOD:path:unixSeconds`, 5-minute skew):
`GET /v1/monitor/targets`, `POST /v1/monitor/probes`, `GET /v1/monitor/roots`,
`GET /v1/monitor/epochs/:id/:epoch`, `POST /v1/monitor/roots/:id/:epoch/signature`.

Webhook and alert events: `guarantee.breached`, `guarantee.under_bonded`, `dispute.raised`,
`dispute.resolved` (to the provider's project) and `payout.claimable` (to projects whose
agent wallet is owed a payout).

## Contracts

| Contract            | Role                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------ |
| `GuaranteeRegistry` | Promises, versioned terms per epoch, receipt signer, pause, maintenance windows      |
| `BondVault`         | USDC bonds, 14-day withdrawal delay, frozen while claims are open                    |
| `MonitorStaking`    | Monitor stakes and the active monitor set                                            |
| `Settlement`        | Epoch roots signed by ≥ 2/3 of monitors, 24 h challenge window, Merkle claims (90 d) |
| `DisputeCourt`      | $25 disputes decided by an arbitrator multisig within 72 h                           |

Every contract is a UUPS proxy owned by a governance multisig, with a guardian (3-of-5
multisig) pause switch, and takes USDC only. Fees have hard upper limits in the contracts.

Deploy (Base Sepolia by default; the deployer wires the contracts, then proposes the multisig
as owner, which must call `acceptOwnership` on each):

```bash
pnpm --filter @aetherpay/contracts build
```

```bash
DEPLOYER_PRIVATE_KEY=0x… OWNER=0x… GUARDIAN=0x… ARBITRATOR=0x… TREASURY=0x… \
  MONITORS=0x…,0x…,0x… pnpm --filter @aetherpay/contracts deploy
```

It prints the `BONDED_*` variables for the API, the dashboard and the monitors.

## Running the pieces

- **API** (`apps/api`): set `BONDED_*` and, to submit roots, finalize epochs and relay claims,
  `RELAYER_PRIVATE_KEY` (a secret; the wallet needs a little ETH for gas). The guarantee
  worker runs every minute unless `RUN_GUARANTEE_WORKER=false`. `FEES_ENABLED=false` keeps
  fees off.
- **Monitor** (`apps/monitor`): one process per region with `MONITOR_PRIVATE_KEY` (a secret,
  registered in `MonitorStaking` and the `Monitor` table), `MONITOR_REGION`, `API_URL`,
  `BONDED_SETTLEMENT`, and optionally `PAYER_PRIVATE_KEY` for the paid probe.
- **Dashboard**: the same `BONDED_*` variables; it never holds a key.

## Business model

Buyers never pay for guarantees. Proposed provider prices, switched on only after the pilot
shows that bonded sellers get more agent calls:

| Fee             | Price                                         |
| --------------- | --------------------------------------------- |
| Covered volume  | 0.75% of payments to a bonded endpoint        |
| Bond            | 2% a year on the locked bond, charged monthly |
| Monitoring plan | $49 a month per endpoint (alerts, dashboards) |
| Dispute         | $25, paid by the losing side                  |

## Known limits (version 1)

- One root per guarantee and epoch; an epoch is never re-opened once its root is on chain.
- In x402 a failed call is often not settled, so it carries no spend and pays nothing; the
  guarantee mostly covers calls that were paid and then failed or answered badly.
- Receipts and probes older than 180 days are deleted; epoch results are kept.
- Tests use Hardhat (Solidity compiled with 0.8.28, Cancun); there is no Foundry suite.
