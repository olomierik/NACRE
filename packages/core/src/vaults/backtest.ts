/**
 * Backtests of well-known, long-only strategies on real oracle price series.
 *
 * Pure: give it prices and timestamps, get the trades, an equity curve and the usual
 * metrics. Indicators are ratios, so they use floating point; this module never handles
 * money (results are returns in basis points and an equity index starting at 10 000).
 *
 * Execution model: the signal is read at a bar's close and the trade happens at the next
 * bar's price (no look-ahead), paying `feeBps` on every buy and every sell. Spot only: the
 * strategy is either fully in the asset or fully in cash. Past results say nothing certain
 * about the future; this is a research tool, not advice.
 */
import { z } from 'zod';

export interface PricePoint {
  /** Epoch milliseconds. */
  t: number;
  /** Price (any unit, e.g. USD). Must be positive. */
  p: number;
}

interface ParamSpec {
  label: string;
  default: number;
  min: number;
  max: number;
}

export interface StrategyInfo {
  id: StrategyId;
  name: string;
  family: 'trend' | 'mean reversion' | 'momentum' | 'benchmark';
  summary: string;
  /** Where the rule comes from. */
  source: string;
  params: Record<string, ParamSpec>;
}

export const STRATEGY_IDS = [
  'sma_cross',
  'donchian',
  'momentum',
  'rsi_reversion',
  'bollinger_reversion',
  'buy_hold',
] as const;
export type StrategyId = (typeof STRATEGY_IDS)[number];

export const STRATEGIES: readonly StrategyInfo[] = [
  {
    id: 'sma_cross',
    name: 'Moving-average crossover',
    family: 'trend',
    summary: 'In the market while the fast average is above the slow one, in cash otherwise.',
    source:
      'Classic trend rule ("golden cross"); see Brock, Lakonishok & LeBaron (1992), Journal of Finance 47(5).',
    params: {
      fast: { label: 'Fast average (bars)', default: 20, min: 2, max: 200 },
      slow: { label: 'Slow average (bars)', default: 50, min: 3, max: 400 },
    },
  },
  {
    id: 'donchian',
    name: 'Donchian breakout (Turtle)',
    family: 'trend',
    summary:
      'Buy a close above the highest close of the entry window; sell below the lowest of the exit window.',
    source:
      'Richard Donchian’s channel rule, as used by the Turtle traders (Faith, "Way of the Turtle", 2007).',
    params: {
      entry: { label: 'Entry window (bars)', default: 20, min: 2, max: 300 },
      exit: { label: 'Exit window (bars)', default: 10, min: 2, max: 300 },
    },
  },
  {
    id: 'momentum',
    name: 'Time-series momentum',
    family: 'momentum',
    summary: 'In the market while the return over the lookback is positive.',
    source:
      'Moskowitz, Ooi & Pedersen, "Time Series Momentum" (2012), Journal of Financial Economics 104(2).',
    params: { lookback: { label: 'Lookback (bars)', default: 60, min: 2, max: 500 } },
  },
  {
    id: 'rsi_reversion',
    name: 'RSI mean reversion',
    family: 'mean reversion',
    summary: 'Buy when RSI drops below the low band, sell when it rises above the high band.',
    source: 'J. Welles Wilder, "New Concepts in Technical Trading Systems" (1978).',
    params: {
      period: { label: 'RSI period (bars)', default: 14, min: 2, max: 100 },
      low: { label: 'Buy below', default: 30, min: 5, max: 50 },
      high: { label: 'Sell above', default: 70, min: 50, max: 95 },
    },
  },
  {
    id: 'bollinger_reversion',
    name: 'Bollinger band reversion',
    family: 'mean reversion',
    summary: 'Buy a close below the lower band; sell once price is back at the average.',
    source: 'John Bollinger, "Bollinger on Bollinger Bands" (2001).',
    params: {
      period: { label: 'Average (bars)', default: 20, min: 2, max: 200 },
      width: { label: 'Band width (std devs, x10)', default: 20, min: 5, max: 40 },
    },
  },
  {
    id: 'buy_hold',
    name: 'Buy and hold',
    family: 'benchmark',
    summary: 'Buy at the start, hold to the end. The yardstick for the others.',
    source: 'Benchmark.',
    params: {},
  },
];

export const strategyConfigSchema = z
  .object({
    id: z.enum(STRATEGY_IDS),
    params: z.record(z.string(), z.number().int()).default({}),
  })
  .strict();
export type StrategyConfig = z.output<typeof strategyConfigSchema>;

export function strategyInfo(id: StrategyId): StrategyInfo {
  const s = STRATEGIES.find((x) => x.id === id);
  if (!s) throw new Error(`Unknown strategy ${id}`);
  return s;
}

/** Params with defaults filled in and clamped to their ranges. */
export function resolveParams(id: StrategyId, given: Record<string, number> = {}) {
  const out: Record<string, number> = {};
  for (const [k, spec] of Object.entries(strategyInfo(id).params)) {
    const v = given[k];
    out[k] = Math.min(spec.max, Math.max(spec.min, Math.round(v ?? spec.default)));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Indicators
// ---------------------------------------------------------------------------

function sma(xs: readonly number[], n: number, i: number): number | null {
  if (i + 1 < n) return null;
  let s = 0;
  for (let k = i - n + 1; k <= i; k++) s += xs[k] ?? 0;
  return s / n;
}

function std(xs: readonly number[], n: number, i: number, mean: number): number {
  let s = 0;
  for (let k = i - n + 1; k <= i; k++) s += ((xs[k] ?? 0) - mean) ** 2;
  return Math.sqrt(s / n);
}

/** Wilder's RSI for every bar (null until `n` changes are seen). */
export function rsiSeries(xs: readonly number[], n: number): (number | null)[] {
  const out: (number | null)[] = xs.map(() => null);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < xs.length; i++) {
    const d = (xs[i] ?? 0) - (xs[i - 1] ?? 0);
    const g = Math.max(d, 0);
    const l = Math.max(-d, 0);
    if (i <= n) {
      gain += g / n;
      loss += l / n;
      if (i < n) continue;
    } else {
      gain = (gain * (n - 1) + g) / n;
      loss = (loss * (n - 1) + l) / n;
    }
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

/** Desired position after each bar's close: true = in the asset. */
export function strategySignals(
  id: StrategyId,
  closes: readonly number[],
  given: Record<string, number> = {},
): boolean[] {
  const p = resolveParams(id, given);
  const n = closes.length;
  const want: boolean[] = new Array<boolean>(n).fill(false);
  let inPos = false;
  const rsi = id === 'rsi_reversion' ? rsiSeries(closes, p.period ?? 14) : [];
  for (let i = 0; i < n; i++) {
    const c = closes[i] ?? 0;
    switch (id) {
      case 'buy_hold':
        inPos = true;
        break;
      case 'sma_cross': {
        const f = sma(closes, p.fast ?? 20, i);
        const s = sma(closes, Math.max(p.slow ?? 50, (p.fast ?? 20) + 1), i);
        inPos = f !== null && s !== null && f > s;
        break;
      }
      case 'momentum': {
        const lb = p.lookback ?? 60;
        inPos = i >= lb && c > (closes[i - lb] ?? Infinity);
        break;
      }
      case 'donchian': {
        const en = p.entry ?? 20;
        const ex = p.exit ?? 10;
        if (!inPos && i >= en) {
          const hi = Math.max(...closes.slice(i - en, i));
          if (c > hi) inPos = true;
        } else if (inPos && i >= ex) {
          const lo = Math.min(...closes.slice(i - ex, i));
          if (c < lo) inPos = false;
        }
        break;
      }
      case 'rsi_reversion': {
        const r = rsi[i];
        if (r !== null && r !== undefined) {
          if (!inPos && r < (p.low ?? 30)) inPos = true;
          else if (inPos && r > (p.high ?? 70)) inPos = false;
        }
        break;
      }
      case 'bollinger_reversion': {
        const per = p.period ?? 20;
        const m = sma(closes, per, i);
        if (m !== null) {
          const lower = m - ((p.width ?? 20) / 10) * std(closes, per, i, m);
          if (!inPos && c < lower) inPos = true;
          else if (inPos && c >= m) inPos = false;
        }
        break;
      }
    }
    want[i] = inPos;
  }
  return want;
}

/**
 * Drops glitch prints: points more than 10x away from the series median (feeds have
 * published a few rounds with the wrong scale at launch, e.g. NVDA on Robinhood Chain in
 * June 2026), then points more than 3x away from the median of their neighbours.
 */
export function cleanSeries(series: readonly PricePoint[]): PricePoint[] {
  const median = (xs: number[]) => {
    const s = [...xs].sort((u, v) => u - v);
    return s[Math.floor(s.length / 2)] ?? 0;
  };
  const valid = series.filter((x) => x.p > 0 && Number.isFinite(x.p));
  const mid = median(valid.map((x) => x.p));
  const pts = valid.filter((x) => x.p <= mid * 10 && x.p >= mid / 10);
  return pts.filter((x, i) => {
    const near = pts
      .slice(Math.max(0, i - 4), i)
      .concat(pts.slice(i + 1, i + 5))
      .map((y) => y.p);
    if (near.length < 2) return true;
    const med = median(near);
    return x.p <= med * 3 && x.p >= med / 3;
  });
}

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------

export interface BacktestTrade {
  side: 'buy' | 'sell';
  t: number;
  price: number;
}

export interface BacktestResult {
  strategy: StrategyId;
  params: Record<string, number>;
  bars: number;
  from: number;
  to: number;
  feeBps: number;
  /** Strategy and buy-and-hold total returns, basis points (after fees for the strategy). */
  returnBps: number;
  buyHoldBps: number;
  /** Largest peak-to-trough fall of the equity curve, basis points (positive). */
  maxDrawdownBps: number;
  /** Annualized Sharpe ratio x100 (risk-free 0), from per-bar returns. */
  sharpeX100: number;
  /** Completed round trips, and how many made money (after fees). */
  roundTrips: number;
  wins: number;
  /** Share of bars spent in the asset, basis points. */
  exposureBps: number;
  /** In the asset after the last bar (what the strategy says to hold now). */
  holdingNow: boolean;
  trades: BacktestTrade[];
  /** Equity index per bar, 10 000 = start. */
  equity: { t: number; v: number }[];
}

export function runBacktest(
  series: readonly PricePoint[],
  id: StrategyId,
  given: Record<string, number> = {},
  feeBps = 10,
): BacktestResult {
  const pts = cleanSeries(series);
  const params = resolveParams(id, given);
  const closes = pts.map((x) => x.p);
  const want = strategySignals(id, closes, params);
  const fee = feeBps / 10_000;

  let cash = 1;
  let units = 0;
  let entryValue = 0;
  let roundTrips = 0;
  let wins = 0;
  let barsIn = 0;
  const trades: BacktestTrade[] = [];
  const equity: { t: number; v: number }[] = [];
  const rets: number[] = [];
  let prev = 1;
  let peak = 1;
  let maxDd = 0;

  for (let i = 0; i < pts.length; i++) {
    const { t, p } = pts[i] as PricePoint;
    // Act on the previous bar's signal at this bar's price.
    const target = i > 0 ? (want[i - 1] ?? false) : false;
    if (target && units === 0) {
      entryValue = cash;
      units = (cash * (1 - fee)) / p;
      cash = 0;
      trades.push({ side: 'buy', t, price: p });
    } else if (!target && units > 0) {
      cash = units * p * (1 - fee);
      units = 0;
      roundTrips++;
      if (cash > entryValue) wins++;
      trades.push({ side: 'sell', t, price: p });
    }
    if (units > 0) barsIn++;
    const value = cash + units * p;
    if (i > 0) rets.push(value / prev - 1);
    prev = value;
    peak = Math.max(peak, value);
    maxDd = Math.max(maxDd, 1 - value / peak);
    equity.push({ t, v: Math.round(value * 10_000) });
  }

  const first = pts[0];
  const last = pts.at(-1);
  const final = equity.at(-1)?.v ?? 10_000;
  const spanSec = first && last ? (last.t - first.t) / 1000 : 0;
  const barSec = pts.length > 1 ? spanSec / (pts.length - 1) : 0;
  const mean = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
  const sd = rets.length
    ? Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length)
    : 0;
  const perYear = barSec > 0 ? (365 * 86_400) / barSec : 0;
  const sharpe = sd > 0 ? (mean / sd) * Math.sqrt(perYear) : 0;

  return {
    strategy: id,
    params,
    bars: pts.length,
    from: first?.t ?? 0,
    to: last?.t ?? 0,
    feeBps,
    returnBps: final - 10_000,
    buyHoldBps: first && last ? Math.round((last.p / first.p - 1) * 10_000) : 0,
    maxDrawdownBps: Math.round(maxDd * 10_000),
    sharpeX100: Math.round(sharpe * 100),
    roundTrips,
    wins,
    exposureBps: pts.length ? Math.round((barsIn / pts.length) * 10_000) : 0,
    holdingNow: want.at(-1) ?? false,
    trades,
    equity,
  };
}

/** Every strategy at default params, best return first. */
export function compareStrategies(series: readonly PricePoint[], feeBps = 10): BacktestResult[] {
  return STRATEGY_IDS.map((id) => runBacktest(series, id, {}, feeBps)).sort(
    (a, b) => b.returnBps - a.returnBps,
  );
}

/** Out-of-sample check of picking the best strategy: see {@link walkForward}. */
export interface WalkForwardResult {
  /** The active strategy that returned most on the first part of the history (default settings). */
  pick: StrategyId;
  /** Where the history was split (epoch ms): the pick saw only data before this. */
  splitAt: number;
  /** The pick's return on the part it was chosen on, basis points. */
  inSampleBps: number;
  /** The pick's return after the split, on data it never saw, basis points. */
  outSampleBps: number;
  /** Buying and holding over the same unseen part, basis points. */
  outBuyHoldBps: number;
  /** Days covered by the unseen part. */
  outDays: number;
}

/**
 * Walk-forward test: choose the active strategy (not buy-and-hold, which is the benchmark)
 * with the best return on the first `trainShare` of the history's time span, then measure
 * that choice only on the rest. The indicators warm up on the
 * earlier data but every signal uses past prices only, so the unseen part is a fair test of
 * "pick the best backtest and run it". Returns null when the history is too short.
 */
export function walkForward(
  series: readonly PricePoint[],
  feeBps = 10,
  trainShare = 0.5,
): WalkForwardResult | null {
  const pts = cleanSeries(series);
  if (pts.length < 80) return null;
  const first = pts[0];
  const last = pts.at(-1);
  if (!first || !last) return null;
  const splitT = first.t + (last.t - first.t) * trainShare;
  const cut = pts.findIndex((x) => x.t >= splitT);
  const split = pts[cut];
  // Too little unseen data says nothing: at least 40 rounds to choose on, 20 to test on,
  // and two weeks of unseen time.
  if (!split || cut < 40 || pts.length - cut < 20 || last.t - split.t < 14 * 86_400_000)
    return null;
  const best = compareStrategies(pts.slice(0, cut + 1), feeBps).find(
    (r) => r.strategy !== 'buy_hold',
  );
  if (!best) return null;
  const full = runBacktest(pts, best.strategy, {}, feeBps);
  const at = (eq: readonly { t: number; v: number }[]) =>
    eq.find((e) => e.t >= split.t)?.v ?? 10_000;
  const endV = full.equity.at(-1)?.v ?? 10_000;
  return {
    pick: best.strategy,
    splitAt: split.t,
    inSampleBps: best.returnBps,
    outSampleBps: Math.round((endV / at(full.equity) - 1) * 10_000),
    outBuyHoldBps: Math.round((last.p / split.p - 1) * 10_000),
    outDays: Math.round((last.t - split.t) / 86_400_000),
  };
}

/** A trade vault's trading bot: which strategy, on which market, with what order size. */
export const botConfigSchema = z
  .object({
    strategy: z.enum(STRATEGY_IDS),
    params: z.record(z.string(), z.number().int()).default({}),
    symbol: z.string().regex(/^[A-Z0-9.]{1,12}$/),
    /** USD per buy, e.g. "100" or "250.50". */
    orderUsd: z.string().regex(/^\d{1,9}(\.\d{1,2})?$/),
    enabled: z.boolean(),
  })
  .strict();
export type BotConfig = z.output<typeof botConfigSchema>;

/**
 * What the bot wants after the latest price: hold the asset or stay in cash. `series` is
 * the oracle history (oldest first); the latest quote is appended when it is newer.
 */
export function botWantsToHold(
  cfg: BotConfig,
  series: readonly PricePoint[],
  latest?: PricePoint,
): { hold: boolean; asOf: number } {
  const pts = cleanSeries(series);
  if (latest && (pts.at(-1)?.t ?? 0) < latest.t) pts.push(latest);
  const want = strategySignals(
    cfg.strategy,
    pts.map((p) => p.p),
    cfg.params,
  );
  return { hold: want.at(-1) ?? false, asOf: pts.at(-1)?.t ?? 0 };
}
