import 'server-only';
import type { PlatformStats, TrackRecord } from '@aetherpay/db';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'https://api.privex.world';

/** GET a public API route, cached by Next for `revalidate` seconds; null on any failure. */
export async function publicGet<T>(path: string, revalidate = 60): Promise<T | null> {
  try {
    const res = await fetch(`${API_URL}${path}`, {
      signal: AbortSignal.timeout(8_000),
      next: { revalidate },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Micro-USD (integer string) as dollars for display. */
export function dollars(micros: string | bigint | null | undefined, digits = 2): string {
  if (micros === null || micros === undefined || micros === '') return '–';
  let big: bigint;
  try {
    big = BigInt(micros);
  } catch {
    return '–';
  }
  const n = Number(big) / 1e6;
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

/**
 * Fills in fields an older API does not send yet (the dashboard and the API deploy
 * separately), so a page never crashes on a field that arrives one release later.
 * Objects merge deeply; anything missing or of the wrong kind takes the default.
 */
export function withDefaults<T>(value: unknown, defaults: T): T {
  if (defaults === null || typeof defaults !== 'object' || Array.isArray(defaults)) {
    if (value === undefined) return defaults;
    if (defaults === null) return value as T;
    return typeof value === typeof defaults ? (value as T) : defaults;
  }
  if (value === null) return defaults;
  const src = (value ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...src };
  for (const [k, d] of Object.entries(defaults as Record<string, unknown>)) {
    out[k] = withDefaults(src[k], d);
  }
  return out as T;
}

const STATS_DEFAULTS: PlatformStats = {
  generatedAt: '',
  weeklyActiveAgents: 0,
  last30d: {
    paymentsApproved: 0,
    paymentsApprovedMicros: '0',
    paymentsBlocked: 0,
    paymentsBlockedMicros: '0',
    epochsSettled: 0,
    epochsBreached: 0,
    payoutsMicros: '0',
  },
  totals: {
    projects: 0,
    agents: 0,
    sealedVaults: 0,
    publicAgents: 0,
    bondedGuarantees: 0,
    bondedMicros: '0',
  },
  retention30d: null,
};

/** Nested parts of a track record; the rest is passed through. */
const RECORD_DEFAULTS = {
  payments: { approved: 0, approvedMicros: '0', blocked: 0 },
  payouts: { count: 0, micros: '0' },
  vaults: { sealed: 0, active: 0 },
};

export async function platformStats(revalidate = 300): Promise<PlatformStats | null> {
  const raw = await publicGet<unknown>('/v1/public/stats', revalidate);
  return raw === null ? null : withDefaults(raw, STATS_DEFAULTS);
}

export function trackRecordOf(raw: unknown): TrackRecord {
  return withDefaults(raw, RECORD_DEFAULTS) as TrackRecord;
}
