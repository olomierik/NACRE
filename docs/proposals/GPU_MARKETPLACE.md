# Proposal: GPU marketplace + Nacre mining pool (feasibility, 2026-12-03)

Status: **approved 2026-12-04** and being built as M18 (listings and pricing), M19 (listing
fee) and M20 (Nacre mining pool). Decisions as built live in docs/DECISIONS.md "GPU
marketplace (M18)"; this file keeps the original feasibility study.

## The idea (founder, 2026-12-03)
- GPU owners list their GPU on Nacre, set their own price, and get paid by users who run
  inference on it. Nacre becomes an inference marketplace.
- Listing costs the owner **5 USD**, paid to a Nacre fee wallet on **Robinhood Chain**.
- Nacre takes **10% of the PRL** the GPU mines, sent to Nacre's PRL fee wallet, through a
  **Nacre mining pool**.

## Verdict: all three are possible

### 1. Inference marketplace with owner-set prices: yes, extends M10–M13
Most of this is already in the plan: miners register (M10), the router sends them traffic
and records earnings (M11), payouts (M12), and a one-line miner agent (M13). The change is
pricing: each listing carries the owner's price per 1M tokens (micro-USD), and the router
picks among healthy, trusted listings by price. Users keep paying with Nacre USD credits
(the existing ledger); owners earn their price minus any Nacre commission.

Facts from Pearl's source (`pearl@88b0d21`):
- Pearl mining **is** inference: the vLLM miner replaces the model's matrix multiplications
  with "NoisyGEMM" kernels and serves an OpenAI-compatible API while it mines
  (`miner/README.md`, `miner/vllm-miner`). So one GPU earns both rental income and PRL.
- **Only NVIDIA sm90 GPUs (H100/H200) can mine today** (`miner/README.md`). Other GPUs could
  still be listed for inference only, but would mine nothing.
- Spot checks (M10) stay essential: an owner could fake outputs or serve a smaller model.

### 2. 10% of mined PRL: yes, but only through a pool Nacre runs
A solo miner's block reward goes straight to the miner's own address. Nacre cannot take a
share of that. A **pool** can, because the pool builds the block's reward transaction:
- Pearl's official gateway has a **pool mode**: set `POOL_STRATUM_URL` and it takes work
  from a "Pearl Stratum v1" pool and submits proofs as shares
  (`miner/pearl-gateway/README.md`).
- In that protocol the pool sends the reward-transaction pieces (`coinb1`/`coinb2` in
  `mining.notify`, `miner/pearl-gateway/src/pearl_gateway/pool_stratum_client.py`), so the
  pool decides who gets paid, including a 10% fee output.
- Pearl publishes the pool **client** but no pool **server**. Nacre would build one:
  a Stratum v1 server, share checking with Pearl's own proof verifier (`py-pearl-mining`:
  `verify_plain_proof_for_cert_version`), block assembly and `submitblock` to our pearld,
  share accounting, and payouts. That is a substantial milestone of its own.
- Enforcement: listing on the marketplace can require the GPU to mine through the Nacre
  pool. The pool sees shares per worker, so we can check it.

**Recommended payout design: pay miners directly in each block's reward transaction.** When
the pool finds a block, the reward transaction pays 90% split by recent shares straight to
each miner's own address, and 10% to Nacre's fee address. Nacre never holds miners' coins
(non-custodial, like the wallet), and there is no hot payout wallet to steal. Payouts can be
spent after 100 blocks (coinbase maturity). The alternative, a classic pool wallet that
collects rewards and pays out in batches, means custody and a hot wallet.

Things to weigh:
- Most public mining pools charge a few percent; 10% only works if marketplace traffic
  makes up for it, since owners can always mine solo or elsewhere.
- Running a pool and distributing rewards may be regulated in some places. Get a legal check.

### 3. 5 USD listing fee on Robinhood Chain: yes
Robinhood Chain is an Ethereum layer 2 that uses ETH for gas. Third-party sources report
its mainnet has been live since 2026-07-01 with **chain ID 4663** (testnet 46630) and public
RPC `https://rpc.mainnet.chain.robinhood.com`. **Confirm with Robinhood's official docs
before configuring real funds.** Sources:
[Bitquery](https://docs.bitquery.io/docs/blockchain/robinhood/robinhood-chain-rpc-chain-id/),
[Alchemii](https://www.alchemii.io/blog/what-is-robinhood-chain),
[ChangeNOW](https://changenow.io/blog/what-is-robinhood-chain).

How it would work: the owner pays from their own EVM wallet to Nacre's fee address. The API
checks the transaction on Robinhood Chain (recipient, token, amount, enough confirmations,
not used before) before the listing goes live. Nacre stores only the public address; its
keys stay offline with the founders. Paying in a **stablecoin** avoids needing a price
feed. Paying in ETH would need an exchange rate.

Both fee wallets (PRL and Robinhood Chain) are just public addresses in configuration.
Their private keys never touch Nacre's servers.

## Where it would fit
After M9 (web wallet), replacing M10–M13 with a marketplace version:
M10 listings (price, hardware check, listing fee) → M11 price-aware routing and earnings →
M12 payouts → **new: Nacre mining pool** (Stratum server, share verification, reward split)
→ M13 agent that sets up pool mode automatically.

## Questions for the founder
1. Besides 10% of mined PRL, should Nacre take a commission on the rental price as well?
2. Listing fee: which token on Robinhood Chain (USDC? ETH?), and is it once per GPU, or
   recurring? Refunds if a GPU fails onboarding?
3. Pool payouts: directly in the block reward (recommended, non-custodial) or a pool wallet?
4. Rental earnings: paid out in PRL, USD, or the owner's choice?
5. GPUs that can't mine (non-H100/H200): allow them for inference only?

## Founder answers (2026-12-03)
1. **Commission on rentals: 5 %** of the rental price, on top of the 10 % of mined PRL.
2. **Listing fee: paid in ETH, recurring, refundable.**
3. **Pool payouts: directly in the block reward** (non-custodial; no pool wallet).
4. **Rental earnings: the owner chooses** PRL or USD.
5. **GPUs that can't mine: yes**, they may serve inference (read as: listed for inference
   only; to confirm, see below).

## Follow-up questions (answered 2026-12-04)

Answers: $5/month in ETH at the day's rate, full refund if never live and pro rata on early
delisting; the 5 % commission and the 15 % network fee both apply; PRL payouts only at
first. Original questions:

- **Listing fee:** how often does it recur (monthly?), and is it still 5 USD, paid as that
  much ETH at the time of payment? (ETH needs an exchange rate source.) When is it refunded:
  if onboarding fails, if the owner delists early (pro rata?), or both?
- **5 % vs the current 15 %:** M11 takes a 15 % network fee on miner-served traffic at
  Nacre's prices. In the marketplace, does the 5 % commission on the owner's price replace
  it?
- **USD payouts:** paying owners in USD needs a payout provider (e.g. Stripe Connect, which
  also needs identity checks for owners). Is that acceptable, or USD as a stablecoin?
- **Answer 5:** confirm it means non-H100/H200 GPUs can be listed to serve inference only.
