# Skill bonds

> `SkillBond.sol` is **unaudited and not deployed anywhere**. Nothing in the app uses it yet.
> It needs an outside audit and the owner's explicit approval before Base mainnet.

Sellers lock USDC, and optionally PIX, behind a skill. When a run fails through the seller's
fault, the buyer is paid from that bond. PIX is the existing token on Base
(`0xc5A08e7f33debFb1017ea15669E2A0FB944CccCc`); no new token is involved.

## How it works

1. **Bond.** `bond(skillId, token, amount)`. The bond belongs to that skill and the sender's
   wallet, so nobody can bond in a seller's name. The minimum applies to USDC only.
2. **Leave.** `requestUnbond`, then `withdraw` after the cooldown. Money in the cooldown can
   still be slashed.
3. **Slash.** The attestor signs an outcome off chain (EIP-712). Anyone may submit it, once per
   run. The amount is capped per run and set aside at once.
4. **Dispute.** The seller has the dispute window to object, and then the arbiter 14 days to
   decide. Nobody objects: the buyer is paid. No decision in time: the seller gets it back.
5. **Collect.** `collect(buyer, token)` sends a buyer what it is owed, to the buyer only.

## Planned settings

| Setting                 | Value                                                   |
| ----------------------- | ------------------------------------------------------- |
| Cooldown                | 7 days (at most 30)                                     |
| Dispute window          | 3 days (at least 1, always shorter than the cooldown)   |
| Paid per failed run     | The run's price in USDC (`SkillRun.heldMicros`), capped |
| Minimum bond, both caps | Still to be decided                                     |

## Who can do what

| Role                          | Can                                                            | Cannot                              |
| ----------------------------- | -------------------------------------------------------------- | ----------------------------------- |
| Owner (timelock)              | Change settings inside fixed limits, the attestor, the arbiter | Move a bond, upgrade the contract   |
| Arbiter (Safe, 2 of 3)        | Decide disputes, void claims, pause, revoke the attestor       | Open a claim, move a bond to itself |
| Attestor (key on our servers) | Sign failed runs, up to the cap                                | Skip the dispute window             |

What users must trust:

- Buyers trust the attestor to report failures, and sellers trust the arbiter to judge disputes.
- The arbiter can hold withdrawals up by pausing. The owner can lift a pause.
- A leaked attestor key can open false claims. The arbiter then revokes it and voids the claims
  inside the dispute window. This only works if somebody watches for new claims.
- PIX trades in a very thin pool, so a PIX bond is a commitment, not money a buyer can count on.

## Tests

- `pnpm --filter @aetherpay/contracts test` runs them on a local chain.
- `BASE_FORK_URL=<Base RPC> npx hardhat test test/skill-bond.test.ts`, in `packages/contracts`,
  runs the same tests on a local copy of Base with the real USDC and PIX.
