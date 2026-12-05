import type { PayoutBatchPayload } from '@nacre/shared';
import { SignerRefusal } from './errors.js';
import type { Journal } from './journal.js';

/**
 * The signer's own spending caps, set on the signer host. They bound what a compromised
 * API could ever take out of the hot wallet, whatever it signs.
 */
export interface Caps {
  maxPayoutGrains: bigint;
  maxBatchGrains: bigint;
  /** Over any rolling 24 hours, counted from the signer's journal. */
  maxDailyGrains: bigint;
}

export function checkCaps(batch: PayoutBatchPayload, caps: Caps, journal: Journal, now: Date) {
  const big = batch.payouts.find((p) => BigInt(p.grains) > caps.maxPayoutGrains);
  if (big)
    throw new SignerRefusal('over_payout_cap', `Payout ${big.id} is over the per-payout cap.`);
  const total = BigInt(batch.totalGrains);
  if (total > caps.maxBatchGrains) {
    throw new SignerRefusal('over_batch_cap', 'The batch is over the per-batch cap.');
  }
  const day = journal.signedSince(new Date(now.getTime() - 24 * 3_600_000));
  if (day + total > caps.maxDailyGrains) {
    throw new SignerRefusal('over_daily_cap', 'The batch would exceed the daily cap.');
  }
}
