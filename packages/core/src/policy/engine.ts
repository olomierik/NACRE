/**
 * Pure policy evaluation. No I/O: callers pass the payment and a usage snapshot.
 */
import { addressEquals, getChain, matchNetwork } from '../chains.js';
import { formatUsd, parseUsd } from '../money.js';
import {
  PERIODS,
  PERIOD_SECONDS,
  type Period,
  type PolicyRules,
  type RequireBond,
} from './schema.js';

export interface PaymentIntent {
  /** Full URL of the paid resource (the host is matched against domain rules). */
  url: string;
  network: string;
  asset: string;
  payTo: string;
  /** Value in USD micros; `undefined` if the asset is not a known USD stablecoin. */
  amountMicros: bigint | undefined;
  at?: Date;
  /**
   * The Bonded API Guarantee covering this endpoint, for `requireBond` rules: `null` when
   * none covers it, `undefined` when the caller did not look (local pre-checks such as the
   * agent SDK). The Privex Labs API always looks, so the rule is enforced there.
   */
  bond?: BondFacts | null;
}

/** What `requireBond` checks, looked up by the caller (the engine does no I/O). */
export interface BondFacts {
  guaranteeId: string;
  /** Registered, not paused, and bonded at or above its floor (the bonded badge). */
  bonded: boolean;
  bondMicros: bigint;
  /** Measured uptime over the last 30 days in percent; null with no record yet. */
  uptimePct30d: number | null;
}

export interface UsageSnapshot {
  /** Spend already counted in each rolling window (settled + reserved), in micros. */
  spentMicros: Partial<Record<Period | 'total', bigint>>;
  /** Payment count per window length in seconds (for `rateLimit`). */
  requestCounts?: Record<number, number>;
}

export type DenyCode =
  | 'PER_REQUEST_LIMIT'
  | 'HOURLY_LIMIT'
  | 'DAILY_LIMIT'
  | 'WEEKLY_LIMIT'
  | 'MONTHLY_LIMIT'
  | 'TOTAL_LIMIT'
  | 'RATE_LIMIT'
  | 'DOMAIN_NOT_ALLOWED'
  | 'DOMAIN_DENIED'
  | 'NETWORK_NOT_ALLOWED'
  | 'NETWORK_DENIED'
  | 'ASSET_NOT_ALLOWED'
  | 'ASSET_DENIED'
  | 'PAYTO_NOT_ALLOWED'
  | 'PAYTO_DENIED'
  | 'OUTSIDE_SCHEDULE'
  | 'MAINNET_NOT_ALLOWED'
  | 'ASSET_NOT_VALUED'
  | 'INVALID_URL'
  | 'NOT_BONDED'
  | 'BOND_TOO_SMALL'
  | 'UPTIME_TOO_LOW'
  /** Set by the AetherPay API, not by the engine. */
  | 'AGENT_PAUSED';

export type PolicyDecision =
  { allowed: true } | { allowed: false; code: DenyCode; reason: string; policy: string };

export interface NamedPolicy {
  /** Label used in deny reasons, e.g. "project" or "agent". */
  name: string;
  rules: PolicyRules;
}

const PERIOD_CODE: Record<Period | 'total', DenyCode> = {
  hourly: 'HOURLY_LIMIT',
  daily: 'DAILY_LIMIT',
  weekly: 'WEEKLY_LIMIT',
  monthly: 'MONTHLY_LIMIT',
  total: 'TOTAL_LIMIT',
};

/** Normalized lowercase hostname, or undefined for a malformed URL. */
export function hostOf(url: string): string | undefined {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
    // URL() keeps IPv6 brackets; strip them so rules can list bare addresses.
    return host.replace(/^\[(.*)\]$/, '$1');
  } catch {
    return undefined;
  }
}

export function matchDomain(pattern: string, host: string): boolean {
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1); // ".example.com"
    return host.endsWith(suffix) && host.length > suffix.length;
  }
  return pattern === host;
}

function matchAsset(pattern: string, network: string, asset: string): boolean {
  const chain = getChain(network);
  if (chain && pattern.toUpperCase() === chain.usdc.symbol) {
    return addressEquals(network, chain.usdc.address, asset);
  }
  return addressEquals(network, pattern, asset);
}

function zonedParts(at: Date, timeZone: string): { day: number; hour: number } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: 'numeric',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(at);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd);
  return { day, hour };
}

function checkBond(
  rule: RequireBond,
  bond: BondFacts | null,
  host: string,
): { code: DenyCode; reason: string } | undefined {
  if (!bond?.bonded) {
    return {
      code: 'NOT_BONDED',
      reason: bond
        ? `${host} has a guarantee but is not bonded right now (paused or below its bond floor)`
        : `${host} is not backed by a bonded guarantee; only bonded APIs may be paid`,
    };
  }
  if (rule.minBondUsd !== undefined) {
    const min = parseUsd(rule.minBondUsd);
    if (bond.bondMicros < min) {
      return {
        code: 'BOND_TOO_SMALL',
        reason: `${host} is bonded with ${formatUsd(bond.bondMicros)}, below the required ${formatUsd(min)}`,
      };
    }
  }
  if (rule.minUptimePct !== undefined) {
    if (bond.uptimePct30d === null) {
      return {
        code: 'UPTIME_TOO_LOW',
        reason: `${host} has no 30-day uptime record yet; ${String(rule.minUptimePct)}% is required`,
      };
    }
    if (bond.uptimePct30d < rule.minUptimePct) {
      return {
        code: 'UPTIME_TOO_LOW',
        reason: `${host} was up ${String(bond.uptimePct30d)}% over 30 days, below the required ${String(rule.minUptimePct)}%`,
      };
    }
  }
  return undefined;
}

/** Whether any of these policies has a `requireBond` rule (callers then look the bond up). */
export function needsBondFacts(policies: readonly NamedPolicy[]): boolean {
  return policies.some((p) => p.rules.requireBond !== undefined);
}

function deny(policy: string, code: DenyCode, reason: string): PolicyDecision {
  return { allowed: false, code, reason, policy };
}

/** Evaluates one policy. Deny rules are checked before allow rules, then limits. */
export function evaluatePolicy(
  named: NamedPolicy,
  intent: PaymentIntent,
  usage: UsageSnapshot,
): PolicyDecision {
  const { rules, name } = named;
  const host = hostOf(intent.url);
  if (!host) return deny(name, 'INVALID_URL', `Resource URL is not valid: ${intent.url}`);

  // --- deny lists ---
  if (rules.deny.domains?.some((p) => matchDomain(p, host))) {
    return deny(name, 'DOMAIN_DENIED', `Domain ${host} is on the deny list`);
  }
  if (rules.deny.networks?.some((p) => matchNetwork(p, intent.network))) {
    return deny(name, 'NETWORK_DENIED', `Network ${intent.network} is on the deny list`);
  }
  if (rules.deny.assets?.some((p) => matchAsset(p, intent.network, intent.asset))) {
    return deny(name, 'ASSET_DENIED', `Asset ${intent.asset} is on the deny list`);
  }
  if (rules.deny.payTo?.some((p) => addressEquals(intent.network, p, intent.payTo))) {
    return deny(name, 'PAYTO_DENIED', `Recipient ${intent.payTo} is on the deny list`);
  }

  // --- allow lists ---
  if (rules.allow.domains && !rules.allow.domains.some((p) => matchDomain(p, host))) {
    return deny(name, 'DOMAIN_NOT_ALLOWED', `Domain ${host} is not on the allow list`);
  }
  if (rules.allow.networks && !rules.allow.networks.some((p) => matchNetwork(p, intent.network))) {
    return deny(name, 'NETWORK_NOT_ALLOWED', `Network ${intent.network} is not allowed`);
  }
  if (
    rules.allow.assets &&
    !rules.allow.assets.some((p) => matchAsset(p, intent.network, intent.asset))
  ) {
    return deny(name, 'ASSET_NOT_ALLOWED', `Asset ${intent.asset} is not allowed`);
  }
  if (
    rules.allow.payTo &&
    !rules.allow.payTo.some((p) => addressEquals(intent.network, p, intent.payTo))
  ) {
    return deny(name, 'PAYTO_NOT_ALLOWED', `Recipient ${intent.payTo} is not on the allow list`);
  }

  // --- bonded APIs only ---
  if (rules.requireBond && intent.bond !== undefined) {
    const d = checkBond(rules.requireBond, intent.bond, host);
    if (d) return deny(name, d.code, d.reason);
  }

  if (rules.testnetOnly && getChain(intent.network)?.testnet !== true) {
    return deny(name, 'MAINNET_NOT_ALLOWED', `Only testnet payments are allowed`);
  }

  // --- schedule ---
  if (rules.schedule) {
    const { day, hour } = zonedParts(intent.at ?? new Date(), rules.schedule.timezone);
    const { days, hours } = rules.schedule;
    if ((days && !days.includes(day)) || (hours && (hour < hours.start || hour >= hours.end))) {
      return deny(name, 'OUTSIDE_SCHEDULE', `Payments are not allowed at this time`);
    }
  }

  // --- rate limit ---
  if (rules.rateLimit) {
    const count = usage.requestCounts?.[rules.rateLimit.windowSeconds] ?? 0;
    if (count >= rules.rateLimit.maxRequests) {
      return deny(
        name,
        'RATE_LIMIT',
        `Rate limit reached: ${rules.rateLimit.maxRequests} payments per ${rules.rateLimit.windowSeconds}s`,
      );
    }
  }

  // --- USD limits ---
  const limitKeys = [...PERIODS, 'total', 'perRequest'] as const;
  const hasUsdLimit = limitKeys.some((k) => rules.limits[k] !== undefined);
  if (!hasUsdLimit) return { allowed: true };
  if (intent.amountMicros === undefined) {
    return deny(
      name,
      'ASSET_NOT_VALUED',
      `Asset ${intent.asset} on ${intent.network} is not a known USD stablecoin, so USD limits cannot be applied`,
    );
  }
  const amount = intent.amountMicros;

  if (rules.limits.perRequest !== undefined) {
    const max = parseUsd(rules.limits.perRequest);
    if (amount > max) {
      return deny(
        name,
        'PER_REQUEST_LIMIT',
        `Price ${formatUsd(amount)} is above the per-request limit of ${formatUsd(max)}`,
      );
    }
  }
  for (const period of [...PERIODS, 'total'] as const) {
    const limit = rules.limits[period];
    if (limit === undefined) continue;
    const max = parseUsd(limit);
    const spent = usage.spentMicros[period] ?? 0n;
    if (spent + amount > max) {
      return deny(
        name,
        PERIOD_CODE[period],
        `${period === 'total' ? 'Total' : capitalize(period)} budget of ${formatUsd(max)} would be exceeded (spent ${formatUsd(spent)}, price ${formatUsd(amount)})`,
      );
    }
  }
  return { allowed: true };
}

/** Evaluates several policies (e.g. project then agent). The first denial wins. */
export function evaluatePolicies(
  policies: readonly NamedPolicy[],
  intent: PaymentIntent,
  usage: UsageSnapshot,
): PolicyDecision {
  for (const p of policies) {
    const decision = evaluatePolicy(p, intent, usage);
    if (!decision.allowed) return decision;
  }
  return { allowed: true };
}

/** Rate-limit windows (seconds) the caller must count payments for. */
export function rateLimitWindows(policies: readonly NamedPolicy[]): number[] {
  const set = new Set<number>();
  for (const p of policies) if (p.rules.rateLimit) set.add(p.rules.rateLimit.windowSeconds);
  return [...set];
}

/** The smallest remaining budget across policies and windows, in micros (undefined = unlimited). */
export function remainingBudget(
  policies: readonly NamedPolicy[],
  usage: UsageSnapshot,
): { micros: bigint; period: Period | 'total' } | undefined {
  let best: { micros: bigint; period: Period | 'total' } | undefined;
  for (const p of policies) {
    for (const period of [...PERIODS, 'total'] as const) {
      const limit = p.rules.limits[period];
      if (limit === undefined) continue;
      const left = parseUsd(limit) - (usage.spentMicros[period] ?? 0n);
      const micros = left < 0n ? 0n : left;
      if (!best || micros < best.micros) best = { micros, period };
    }
  }
  return best;
}

export { PERIOD_SECONDS };

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
