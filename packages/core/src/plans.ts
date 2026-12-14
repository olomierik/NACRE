/**
 * Paid plans. Pro is paid in USDC from the user's own wallet (no card processor, no custody):
 * each verified payment extends Pro by whole months. Amounts are integer micro-USD.
 */
export type PlanId = 'FREE' | 'PRO';

export interface PlanLimits {
  agents: number;
  /** Spend vaults (sealed limits). */
  vaults: number;
  /** Bonded guarantees (one per endpoint). */
  guarantees: number;
  /** Slack / Discord / Telegram alert channels. */
  alertChannels: number;
  /** Marketplace listings. */
  listings: number;
}

export const PLAN_LIMITS: Readonly<Record<PlanId, PlanLimits>> = {
  FREE: { agents: 3, vaults: 3, guarantees: 1, alertChannels: 1, listings: 1 },
  PRO: { agents: 50, vaults: 100, guarantees: 20, alertChannels: 20, listings: 20 },
};

/** Pro price per month, micro-USD ($29). */
export const PRO_MONTHLY_MICROS = 29_000_000n;
export const MAX_PREPAID_MONTHS = 24;

export const PLAN_FEATURES: Readonly<Record<PlanId, readonly string[]>> = {
  FREE: [
    'Buy and sell skills, and keep 85% of each paid run',
    '3 agents, 3 spend vaults',
    '1 bonded API in the testnet pilot, with a public record',
    '1 alert channel, 1 API listing',
    'Spending limits for every connected app and agent',
  ],
  PRO: [
    'Everything in Free',
    '50 agents, 100 spend vaults',
    '20 bonded APIs in the testnet pilot',
    '20 alert channels (Slack, Discord, Telegram)',
    '20 API listings',
  ],
};

/** The plan in force at `now`: PRO only while a payment covers it. */
export function activePlan(p: { plan: PlanId; planUntil: Date | null }, now = new Date()): PlanId {
  return p.plan === 'PRO' && p.planUntil !== null && p.planUntil > now ? 'PRO' : 'FREE';
}

export function limitsFor(p: { plan: PlanId; planUntil: Date | null }, now = new Date()) {
  return PLAN_LIMITS[activePlan(p, now)];
}

/**
 * Whole months a USDC payment buys (rounded down, capped), and the new end date: a renewal
 * before expiry adds to the current end, otherwise it starts now.
 */
export function proExtension(
  amountMicros: bigint,
  currentUntil: Date | null,
  now = new Date(),
): { months: number; paidUntil: Date } | null {
  const raw = amountMicros / PRO_MONTHLY_MICROS;
  if (raw < 1n) return null;
  const months = Number(raw > BigInt(MAX_PREPAID_MONTHS) ? BigInt(MAX_PREPAID_MONTHS) : raw);
  const start = currentUntil !== null && currentUntil > now ? currentUntil : now;
  const paidUntil = new Date(start);
  paidUntil.setUTCMonth(paidUntil.getUTCMonth() + months);
  return { months, paidUntil };
}
