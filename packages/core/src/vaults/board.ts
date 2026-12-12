/**
 * The public market board: each featured market's last oracle updates, read on chain.
 *
 * Built for one long-lived server: feeds are read one at a time with a pause between them
 * (public RPCs rate-limit bursts), the result is kept in memory and refreshed in the
 * background, and a feed that comes back short keeps its previous history until a full
 * read succeeds. Prices stay as 8-decimal integer strings.
 */
import {
  MARKET_SEEDS,
  readFeedHistory,
  readFeedSeries,
  rpcFallbackFetch,
  type MarketSeed,
} from './markets.js';

/** Markets shown on the landing page, in order. */
export const FEATURED_SYMBOLS = [
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'LINK',
  'ENA',
  'BNB',
  'AVAX',
  'NVDA',
  'TSLA',
  'AAPL',
  'MSFT',
  'GOOGL',
  'AMZN',
  'META',
  'PLTR',
  'COIN',
  'ANT',
] as const;

export interface BoardEntry {
  symbol: string;
  name: string;
  kind: 'stock' | 'crypto';
  priceChainId: number;
  feed: string;
  roundId: string;
  /** Latest answer, 8 decimals, as an integer string. */
  priceE8: string;
  updatedAt: string;
  /** Oldest first; p is an 8-decimal integer string, t is epoch milliseconds. */
  history: { t: number; p: string }[];
}

export interface BoardSnapshot {
  refreshedAt: string | null;
  markets: BoardEntry[];
}

export interface MarketBoardOptions {
  /** Endpoints per chain, tried in order. */
  rpcUrls: (chainId: number) => readonly string[];
  symbols?: readonly string[];
  points?: number;
  /** Pause between feeds. Default 300 ms. */
  paceMs?: number;
  /** Refresh when the snapshot is older than this. Default 60 s. */
  ttlMs?: number;
  fetchImpl?: typeof fetch;
  onError?: (symbol: string, err: unknown) => void;
}

export class MarketBoard {
  private entries = new Map<string, BoardEntry>();
  private refreshedAt = 0;
  private running: Promise<void> | null = null;

  constructor(private readonly opts: MarketBoardOptions) {}

  /** The current snapshot; starts a background refresh when it is stale. */
  async snapshot(waitMs = 15_000): Promise<BoardSnapshot> {
    if (Date.now() - this.refreshedAt > (this.opts.ttlMs ?? 60_000)) void this.refresh();
    if (this.entries.size === 0 && this.running) {
      await Promise.race([this.running, new Promise((r) => setTimeout(r, waitMs))]);
    }
    const order = this.opts.symbols ?? FEATURED_SYMBOLS;
    return {
      refreshedAt: this.refreshedAt ? new Date(this.refreshedAt).toISOString() : null,
      markets: order.flatMap((s) => {
        const e = this.entries.get(s);
        return e ? [e] : [];
      }),
    };
  }

  /** Reads every featured feed once, in order. Concurrent calls share one run. */
  refresh(): Promise<void> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    const seeds = (this.opts.symbols ?? FEATURED_SYMBOLS)
      .map((s) => MARKET_SEEDS.find((m) => m.symbol === s))
      .filter((m): m is MarketSeed => m !== undefined);
    for (const [i, m] of seeds.entries()) {
      if (i > 0) await new Promise((r) => setTimeout(r, this.opts.paceMs ?? 300));
      const urls = this.opts.rpcUrls(m.priceChainId);
      const rpcUrl = urls[0];
      if (!rpcUrl) continue;
      try {
        const h = await readFeedHistory(m.feed, {
          rpcUrl,
          points: this.opts.points ?? 24,
          timeoutMs: 6_000,
          retries: 2,
          fetchImpl: rpcFallbackFetch(urls, this.opts.fetchImpl ?? fetch),
        });
        const last = h.at(-1);
        if (!last) continue;
        const prev = this.entries.get(m.symbol);
        const history = h.map((p) => ({ t: p.updatedAt.getTime(), p: p.priceE8.toString() }));
        // A short read (rate-limited history) keeps the earlier history, plus the new answer.
        const merged =
          prev && history.length < prev.history.length / 2
            ? [...prev.history.filter((p) => p.t < last.updatedAt.getTime()), ...history].slice(
                -(this.opts.points ?? 24),
              )
            : history;
        this.entries.set(m.symbol, {
          symbol: m.symbol,
          name: m.name,
          kind: m.kind,
          priceChainId: m.priceChainId,
          feed: m.feed,
          roundId: last.roundId.toString(),
          priceE8: last.priceE8.toString(),
          updatedAt: last.updatedAt.toISOString(),
          history: merged,
        });
      } catch (err) {
        this.opts.onError?.(m.symbol, err);
      }
    }
    this.refreshedAt = Date.now();
  }
}

export interface SeriesSnapshot {
  symbol: string;
  name: string;
  kind: 'stock' | 'crypto';
  priceChainId: number;
  feed: string;
  refreshedAt: string;
  /** Oldest first; p is an 8-decimal integer string, t is epoch milliseconds. */
  points: { t: number; p: string }[];
}

export interface SeriesCacheOptions {
  rpcUrls: (chainId: number) => readonly string[];
  days?: number;
  points?: number;
  /** Re-read a series older than this. Default 1 h. */
  ttlMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Longer oracle histories for backtests, one market at a time (public RPCs rate-limit
 * bursts), cached in memory. A failed refresh keeps serving the last good series, and a
 * stale one is served at once while it refreshes in the background (stale-while-
 * revalidate), so a page never waits on a chain re-read once a market has been loaded.
 */
export class SeriesCache {
  private cache = new Map<string, SeriesSnapshot>();
  private queue: Promise<unknown> = Promise.resolve();
  private inflight = new Map<string, Promise<SeriesSnapshot | null>>();

  constructor(private readonly opts: SeriesCacheOptions) {}

  async get(symbol: string): Promise<SeriesSnapshot | null> {
    const m = MARKET_SEEDS.find((x) => x.symbol === symbol.toUpperCase());
    if (!m) return null;
    const have = this.cache.get(m.symbol);
    if (have && Date.now() - Date.parse(have.refreshedAt) < (this.opts.ttlMs ?? 3_600_000)) {
      return have;
    }
    let p = this.inflight.get(m.symbol);
    if (!p) {
      // Serialize reads across markets.
      p = this.queue.then(() => this.read(m)).finally(() => this.inflight.delete(m.symbol));
      this.queue = p.catch(() => null);
      this.inflight.set(m.symbol, p);
    }
    if (have) return have; // stale: serve it now, the refresh lands for the next caller
    return await p;
  }

  /** One chain read of a market's history (a seam for tests). */
  protected async read(m: MarketSeed): Promise<SeriesSnapshot | null> {
    const urls = this.opts.rpcUrls(m.priceChainId);
    const rpcUrl = urls[0];
    if (!rpcUrl) return null;
    try {
      const pts = await readFeedSeries(m.feed, {
        rpcUrl,
        days: this.opts.days ?? 180,
        points: this.opts.points ?? 360,
        timeoutMs: 10_000,
        retries: 2,
        fetchImpl: rpcFallbackFetch(urls, this.opts.fetchImpl ?? fetch),
      });
      if (pts.length < 2) return null;
      const snap: SeriesSnapshot = {
        symbol: m.symbol,
        name: m.name,
        kind: m.kind,
        priceChainId: m.priceChainId,
        feed: m.feed,
        refreshedAt: new Date().toISOString(),
        points: pts.map((x) => ({ t: x.updatedAt.getTime(), p: x.priceE8.toString() })),
      };
      this.cache.set(m.symbol, snap);
      return snap;
    } catch {
      return null;
    }
  }
}
