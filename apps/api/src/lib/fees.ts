import type { Env } from '../config/env.js';

export type PlanName = 'free' | 'pro' | 'team';

/**
 * Platform fee for a BYOK request: basis points of the equivalent token value at our list
 * price, rounded up to the micro-dollar. The provider bills the developer for tokens; we
 * never mark tokens up (PRODUCT.md).
 */
export function byokPlatformFeeMicros(
  equivalentValueMicros: bigint,
  plan: PlanName,
  env: Env,
): bigint {
  const bps =
    plan === 'team'
      ? env.BYOK_FEE_BPS_TEAM
      : plan === 'pro'
        ? env.BYOK_FEE_BPS_PRO
        : env.BYOK_FEE_BPS_FREE;
  return (equivalentValueMicros * BigInt(bps) + 9_999n) / 10_000n;
}
