import { GRAINS_PER_PRL } from '../../chain/amount.js';
import { usdToMicros } from '../../lib/money.js';

/** Highest PRL price an admin can enter: 1,000,000 USD per PRL (a typo guard, not a forecast). */
const MAX_USD_MICROS_PER_PRL = 1_000_000n * 1_000_000n;

/** "0.25" (USD per 1 PRL) → 250000n micro-dollars per PRL. Exact; no floats. */
export function parseUsdPerPrl(input: string): bigint {
  const micros = usdToMicros(input);
  if (micros <= 0n || micros > MAX_USD_MICROS_PER_PRL) {
    throw new RangeError('The PRL price must be above 0 and at most 1,000,000 USD.');
  }
  return micros;
}

/**
 * USD owed → PRL grains at a rate of `usdMicrosPerPrl` micro-dollars per PRL, rounded down
 * so Nacre never pays out more than the miner earned.
 */
export function microsToGrains(amountMicros: bigint, usdMicrosPerPrl: bigint): bigint {
  if (amountMicros < 0n || usdMicrosPerPrl <= 0n) throw new RangeError('invalid conversion');
  return (amountMicros * GRAINS_PER_PRL) / usdMicrosPerPrl;
}
