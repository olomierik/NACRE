/**
 * Payout formula, per buyer b and epoch:
 *
 *   payout_b = min( k * spend_b,  cap * spend_b / sum_j spend_j,  cap * 20% )
 *
 * k is the provider's multiple, spend comes from verified receipts in breached minutes, the
 * epoch cap is shared among buyers in proportion to spend, and no buyer takes more than 20%
 * of the cap (version 1). Integer micro-USD, rounded down, so the total never exceeds the cap.
 */
import { MAX_BUYER_SHARE_BPS } from './terms.js';

export function computePayouts(
  spend: ReadonlyMap<string, bigint>,
  multiple: number,
  capMicros: bigint,
  maxBuyerShareBps: number = MAX_BUYER_SHARE_BPS,
): Map<string, bigint> {
  const total = [...spend.values()].reduce((n, v) => n + v, 0n);
  const out = new Map<string, bigint>();
  if (total <= 0n || capMicros <= 0n) return out;
  const perBuyerCap = (capMicros * BigInt(maxBuyerShareBps)) / 10_000n;
  for (const [buyer, s] of spend) {
    if (s <= 0n) continue;
    const byMultiple = BigInt(multiple) * s;
    const byShare = (capMicros * s) / total;
    let p = byMultiple < byShare ? byMultiple : byShare;
    if (p > perBuyerCap) p = perBuyerCap;
    if (p > 0n) out.set(buyer, p);
  }
  return out;
}

export function sumPayouts(p: ReadonlyMap<string, bigint>): bigint {
  return [...p.values()].reduce((n, v) => n + v, 0n);
}
