import 'server-only';
/**
 * Landing-page data. Everything here is real: Chainlink answers read on chain, and
 * aggregate counts from our own database. Nothing is simulated. Values are converted to
 * plain numbers for display only (money logic elsewhere stays in integers).
 */
import {
  FEATURED_SYMBOLS,
  PRICE_CHAINS,
  MARKET_SEEDS,
  rpcFallbackFetch,
  rpcUrlsFor,
  marketLogo,
  readFeedHistory,
  type BoardSnapshot,
  type MarketSeed,
} from '@aetherpay/core';
import { unstable_cache } from 'next/cache';
import { prisma } from '@/lib/db';

/** Markets shown with live charts on the landing page. */
export const FEATURED = FEATURED_SYMBOLS;

export interface BoardPoint {
  t: number;
  p: number;
}

export interface BoardMarket {
  symbol: string;
  name: string;
  kind: 'stock' | 'crypto';
  logo: string | null;
  chain: { id: number; name: string; logo: string };
  feed: string;
  /** Latest Chainlink answer in USD, display only. */
  price: number;
  updatedAt: number;
  roundId: string;
  /** Last oracle updates, oldest first. */
  history: BoardPoint[];
}

function rpcUrls(chainId: number): string[] {
  const env =
    chainId === 4663
      ? process.env.ROBINHOOD_RPC_URL
      : chainId === 42161
        ? process.env.ARBITRUM_RPC_URL
        : undefined;
  return rpcUrlsFor(chainId, env);
}

async function readBoard(m: MarketSeed, retries = 1): Promise<BoardMarket | null> {
  const chain = PRICE_CHAINS[m.priceChainId];
  if (!chain) return null;
  try {
    const h = await readFeedHistory(m.feed, {
      rpcUrl: rpcUrls(m.priceChainId)[0] ?? '',
      fetchImpl: rpcFallbackFetch(rpcUrls(m.priceChainId)),
      points: 24,
      timeoutMs: 5_000,
      retries,
    });
    const last = h.at(-1);
    if (!last) return null;
    return {
      symbol: m.symbol,
      name: m.name,
      kind: m.kind,
      logo: marketLogo(m.symbol),
      chain: { id: chain.id, name: chain.name, logo: chain.logo },
      feed: m.feed,
      price: Number(last.priceE8) / 1e8,
      updatedAt: last.updatedAt.getTime(),
      roundId: last.roundId.toString(),
      history: h.map((x) => ({ t: x.updatedAt.getTime(), p: Number(x.priceE8) / 1e8 })),
    };
  } catch {
    return null;
  }
}

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'https://api.privex.world';

/**
 * The board as served by our API, which reads the feeds from one long-lived server (shared
 * serverless IPs get rate-limited by public RPCs). Null if the API is unreachable.
 */
async function boardFromApi(): Promise<BoardMarket[] | null> {
  try {
    const res = await fetch(`${API_URL}/v1/public/board`, {
      signal: AbortSignal.timeout(8_000),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const snap = (await res.json()) as BoardSnapshot;
    const rows = snap.markets.flatMap((e): BoardMarket[] => {
      const chain = PRICE_CHAINS[e.priceChainId];
      if (!chain) return [];
      return [
        {
          symbol: e.symbol,
          name: e.name,
          kind: e.kind,
          logo: marketLogo(e.symbol),
          chain: { id: chain.id, name: chain.name, logo: chain.logo },
          feed: e.feed,
          price: Number(e.priceE8) / 1e8,
          updatedAt: Date.parse(e.updatedAt),
          roundId: e.roundId,
          history: e.history.map((p) => ({ t: p.t, p: Number(p.p) / 1e8 })),
        },
      ];
    });
    return rows.length > 0 ? rows : null;
  } catch {
    return null;
  }
}

/** Live board for the featured markets; cached for 60 s across visitors. */
export const landingBoard = unstable_cache(
  async (): Promise<BoardMarket[]> => {
    const fromApi = await boardFromApi();
    if (fromApi) return fromApi;
    // Fallback: read the feeds directly.
    const seeds = FEATURED.map((s) => MARKET_SEEDS.find((m) => m.symbol === s)).filter(
      (m): m is MarketSeed => m !== undefined,
    );
    // Four feeds at a time: public RPCs rate-limit larger bursts of batch calls.
    const rows: (BoardMarket | null)[] = [];
    for (let i = 0; i < seeds.length; i += 4) {
      rows.push(...(await Promise.all(seeds.slice(i, i + 4).map((m) => readBoard(m)))));
    }
    // Second pass, one feed at a time, for any that came back without history (shared
    // hosting IPs hit public RPC limits more often).
    for (const [i, m] of seeds.entries()) {
      const row = rows[i];
      if (row && row.history.length > 1) continue;
      await new Promise((r) => setTimeout(r, 250));
      const again = await readBoard(m, 2);
      if (again && again.history.length > (row?.history.length ?? 0)) rows[i] = again;
    }
    return rows.filter((r): r is BoardMarket => r !== null);
  },
  ['landing-board-v4'],
  { revalidate: 60 },
);

export interface PlatformStats {
  sealedVaults: number;
  agents: number;
  ordersChecked: number;
  ordersRefused: number;
  halts: number;
  paymentsChecked: number;
  paymentsDenied: number;
}

/** Aggregate counts only (no project, agent or wallet details). Null if the DB is down. */
export const platformStats = unstable_cache(
  async (): Promise<PlatformStats | null> => {
    if (!process.env.DATABASE_URL) return null;
    const now = new Date();
    // Wrapped so a synchronous throw (e.g. client creation) also becomes "no stats".
    const work = Promise.resolve().then(() =>
      Promise.all([
        prisma.vault.count({ where: { sealedAt: { not: null }, sealedUntil: { gt: now } } }),
        prisma.agent.count(),
        prisma.tradeOrder.count(),
        prisma.tradeOrder.count({ where: { result: 'REFUSED' } }),
        prisma.tradeOrder.count({ where: { result: 'HALTED' } }),
        prisma.payment.count({ where: { direction: 'OUTBOUND' } }),
        prisma.payment.count({ where: { direction: 'OUTBOUND', status: 'DENIED' } }),
      ]).then(
        ([
          sealedVaults,
          agents,
          ordersChecked,
          ordersRefused,
          halts,
          paymentsChecked,
          paymentsDenied,
        ]) => ({
          sealedVaults,
          agents,
          ordersChecked,
          ordersRefused,
          halts,
          paymentsChecked,
          paymentsDenied,
        }),
      ),
    );
    const cap = new Promise<null>((resolve) => {
      setTimeout(() => {
        resolve(null);
      }, 4_000);
    });
    try {
      return await Promise.race([work, cap]);
    } catch {
      return null;
    }
  },
  ['landing-stats-v1'],
  { revalidate: 60 },
);

export function formatPrice(p: number): string {
  const digits = p >= 1000 ? 0 : p >= 1 ? 2 : 4;
  return `$${p.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
