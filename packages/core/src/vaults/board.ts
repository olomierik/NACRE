/**
 * The public market board: each featured market's last oracle updates, read on chain.
 *
 * Built for one long-lived server: feeds are read one at a time with a pause between them
 * (public RPCs rate-limit bursts), the result is kept in memory and refreshed in the
 * background, and a feed that comes back short keeps its previous history until a full
 * read succeeds. Prices stay as 8-decimal integer strings.
 */
import { MARKET_SEEDS, readFeedHistory, type MarketSeed } from './markets.js';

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
  rpcFor: (chainId: number) => string | undefined;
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
      const rpcUrl = this.opts.rpcFor(m.priceChainId);
      if (!rpcUrl) continue;
      try {
        const h = await readFeedHistory(m.feed, {
          rpcUrl,
          points: this.opts.points ?? 24,
          timeoutMs: 6_000,
          retries: 2,
          ...(this.opts.fetchImpl ? { fetchImpl: this.opts.fetchImpl } : {}),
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
