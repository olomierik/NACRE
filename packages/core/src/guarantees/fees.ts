/**
 * Business model. Providers pay, buyers use guarantees for free. These are proposed starting
 * prices to test in the pilot, not market data; fees switch on only after the pilot shows
 * that bonded sellers get more agent calls. Both on-chain fees (covered volume, bond) are set
 * by governance under hard upper limits written into the contracts.
 */

/** Covered-volume fee: 0.75% of payments to a bonded endpoint, charged at each epoch close. */
export const COVERED_VOLUME_FEE_BPS = 75;
/** Bond fee: 2% a year on the locked bond, charged monthly. */
export const BOND_FEE_BPS_PER_YEAR = 200;
/** Monitoring plan: alerts and detailed dashboards, per endpoint per month. */
export const MONITORING_PLAN_MICROS = 49_000_000n;
/** Dispute fee, paid by the losing side. */
export const DISPUTE_FEE_MICROS = 25_000_000n;

/** Hard limits in the contracts: governance can never set fees above these. */
export const MAX_PROTOCOL_FEE_BPS = 200;
export const MAX_BOND_FEE_BPS_PER_YEAR = 500;

const YEAR_SECONDS = 365n * 86_400n;

export function coveredVolumeFee(
  volumeMicros: bigint,
  bps: number = COVERED_VOLUME_FEE_BPS,
): bigint {
  return (volumeMicros * BigInt(bps)) / 10_000n;
}

export function bondFee(
  bondMicros: bigint,
  seconds: number,
  bpsPerYear: number = BOND_FEE_BPS_PER_YEAR,
): bigint {
  return (bondMicros * BigInt(bpsPerYear) * BigInt(seconds)) / (10_000n * YEAR_SECONDS);
}

/**
 * A provider's monthly bill: covered-volume fee + a month of bond fee + monitoring plans.
 * $20,000 a month through x402, a $10,000 bond and one endpoint: $150 + ~$16.44 + $49.
 */
export function monthlyProviderCost(input: {
  volumeMicros: bigint;
  bondMicros: bigint;
  endpoints: number;
}): { volumeFee: bigint; bondFee: bigint; monitoring: bigint; total: bigint } {
  const v = coveredVolumeFee(input.volumeMicros);
  const b = bondFee(input.bondMicros, 30 * 86_400);
  const m = MONITORING_PLAN_MICROS * BigInt(input.endpoints);
  return { volumeFee: v, bondFee: b, monitoring: m, total: v + b + m };
}
