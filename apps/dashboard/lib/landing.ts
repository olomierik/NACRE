import 'server-only';
import { MARKET_SEEDS } from '@aetherpay/core';
import { prices } from '@/lib/vaults';

/** Symbols shown on the landing page (ticker and arena). */
export const LANDING_SYMBOLS = [
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'LINK',
  'ENA',
  'AVAX',
  'NVDA',
  'TSLA',
  'AAPL',
  'MSFT',
  'GOOGL',
  'AMZN',
  'META',
  'AMD',
  'PLTR',
  'COIN',
  'QQQ',
] as const;

/**
 * Rough fallback prices for the simulation when a feed cannot be read in time. They are
 * only used inside the arena, which is labelled "demo prices" in that case.
 */
const FALLBACK: Record<string, number> = {
  BTC: 47_000,
  ETH: 1_450,
  SOL: 57,
  XRP: 0.78,
  LINK: 7,
  ENA: 0.1,
  AVAX: 5.6,
  NVDA: 127,
  TSLA: 240,
  AAPL: 210,
  MSFT: 420,
  GOOGL: 170,
  AMZN: 190,
  META: 520,
  AMD: 150,
  PLTR: 30,
  COIN: 210,
  QQQ: 470,
};

export interface LandingQuote {
  symbol: string;
  name: string;
  kind: 'stock' | 'crypto';
  /** Live Chainlink price in USD, or null when the feed did not answer in time. */
  price: number | null;
  updatedAt: string | null;
}

/** Live Chainlink prices for the landing page, never waiting more than `capMs`. */
export async function landingQuotes(capMs = 2_500): Promise<LandingQuote[]> {
  const seeds = LANDING_SYMBOLS.map((s) => MARKET_SEEDS.find((m) => m.symbol === s)).filter(
    (m) => m !== undefined,
  );
  const timeout = new Promise<null>((resolve) => {
    setTimeout(() => {
      resolve(null);
    }, capMs);
  });
  const read = await Promise.all(
    seeds.map((m) =>
      Promise.race([
        prices()
          .quote(m)
          .catch(() => null),
        timeout,
      ]),
    ),
  );
  return seeds.map((m, i) => {
    const q = read[i];
    return {
      symbol: m.symbol,
      name: m.name,
      kind: m.kind,
      // Display only: an 8-decimal integer turned into a float for the ticker.
      price: q ? Number(q.priceE8) / 1e8 : null,
      updatedAt: q ? q.updatedAt.toISOString() : null,
    };
  });
}

export function fallbackPrice(symbol: string): number {
  return FALLBACK[symbol] ?? 100;
}

export function formatPrice(p: number): string {
  const digits = p >= 1000 ? 0 : p >= 1 ? 2 : 4;
  return `$${p.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
