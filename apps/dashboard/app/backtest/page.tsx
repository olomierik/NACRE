import {
  FEATURED_SYMBOLS,
  MARKET_SEEDS,
  STRATEGIES,
  STRATEGY_IDS,
  compareStrategies,
  marketLogo,
  resolveParams,
  runBacktest,
  walkForward,
  type StrategyId,
} from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { AssetIcon } from '@/components/asset-icon';
import { EquityChart } from '@/components/equity-chart';
import { marketSeries, toPricePoints } from '@/lib/series';

export const metadata: Metadata = { title: 'Backtest strategies' };

const pct = (bps: number) => `${bps >= 0 ? '+' : ''}${(bps / 100).toFixed(1)}%`;
const tone = (bps: number) => (bps >= 0 ? 'text-[var(--l-green)]' : 'text-[var(--l-red)]');

type Search = Record<string, string | undefined>;

export default async function Backtest({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const symbol =
    MARKET_SEEDS.find((m) => m.symbol === (sp.symbol ?? 'BTC').toUpperCase())?.symbol ?? 'BTC';
  const feeBps = Math.min(500, Math.max(0, Number(sp.feeBps ?? 10) || 0));
  // Every featured market's history (cached by the API), for the scoreboard.
  const board = await Promise.all(
    FEATURED_SYMBOLS.map(async (s) => {
      const snap = await marketSeries(s);
      const pts = snap ? toPricePoints(snap) : [];
      return { symbol: s, pts, wf: walkForward(pts, feeBps) };
    }),
  );
  const scored = board.flatMap((b) => (b.wf ? [{ symbol: b.symbol, wf: b.wf }] : []));
  const beat = scored.filter((b) => b.wf.outSampleBps > b.wf.outBuyHoldBps).length;
  const positive = scored.filter((b) => b.wf.outSampleBps > 0).length;
  const mine = board.find((b) => b.symbol === symbol);
  const strategy: StrategyId = STRATEGY_IDS.includes(sp.strategy as StrategyId)
    ? (sp.strategy as StrategyId)
    : (mine?.wf?.pick ?? 'sma_cross');
  const given: Record<string, number> = {};
  for (const [k, v] of Object.entries(sp)) {
    if (k.startsWith('p_') && v && /^\d{1,4}$/.test(v)) given[k.slice(2)] = Number(v);
  }
  const params = resolveParams(strategy, given);
  const info = STRATEGIES.find((s) => s.id === strategy);
  const market = MARKET_SEEDS.find((m) => m.symbol === symbol);

  const series = mine ? null : await marketSeries(symbol);
  const pts = mine ? mine.pts : series ? toPricePoints(series) : [];
  const wf = mine?.wf ?? walkForward(pts, feeBps);
  const result = pts.length > 10 ? runBacktest(pts, strategy, params, feeBps) : null;
  const hold = pts.length > 10 ? runBacktest(pts, 'buy_hold', {}, feeBps) : null;
  const ranking = pts.length > 10 ? compareStrategies(pts, feeBps) : [];
  const href = (o: Partial<Record<string, string>>) => {
    const q = new URLSearchParams({ symbol, strategy, feeBps: String(feeBps), ...o });
    return `/backtest?${q.toString()}`;
  };

  return (
    <AppShell>
      <div className="landing min-h-screen">
        <main className="mx-auto max-w-7xl px-6 py-10">
          <p className="hud-label">Backtest</p>
          <h1 className="mt-2 text-3xl font-semibold">Test a strategy on real oracle history</h1>
          <p className="mt-2 max-w-3xl text-[var(--l-dim)]">
            About six months of actual Chainlink rounds for the market (no synthetic data), the
            signal read at each close and traded at the next price, with fees on every buy and sell.
            Spot only: fully in the asset or in cash. Past results do not predict future ones; this
            is a research tool, not investment advice.
          </p>

          {scored.length > 0 ? (
            <section className="panel mt-8 overflow-hidden">
              <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--l-line)] p-5">
                <div>
                  <p className="hud-label">Walk-forward check</p>
                  <h2 className="mt-1 text-xl font-semibold">
                    How a backtest pick did on data it never saw
                  </h2>
                  <p className="mt-1 max-w-2xl text-sm text-[var(--l-dim)]">
                    For each market the strategy with the best return on the first half of its
                    history is chosen, then judged only on the second half. A few months on a
                    handful of markets is a small sample: treat this as a sanity check, not evidence
                    that a strategy will work.
                  </p>
                </div>
                <div className="flex gap-6">
                  <div>
                    <p className="hud-label">Beat buy and hold</p>
                    <p className="font-mono text-3xl text-[var(--l-cyan)]">
                      {beat}/{scored.length}
                    </p>
                  </div>
                  <div>
                    <p className="hud-label">Made money</p>
                    <p className="font-mono text-3xl text-[var(--l-green)]">
                      {positive}/{scored.length}
                    </p>
                  </div>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-[var(--l-dim)]">
                    <tr>
                      <th className="px-5 py-2 font-normal">Market</th>
                      <th className="py-2 font-normal">Picked strategy</th>
                      <th className="py-2 text-right font-normal">Unseen period</th>
                      <th className="py-2 text-right font-normal">Buy and hold</th>
                      <th className="py-2 pr-5 text-right font-normal">Edge</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...scored]
                      .sort(
                        (a, b) =>
                          b.wf.outSampleBps -
                          b.wf.outBuyHoldBps -
                          (a.wf.outSampleBps - a.wf.outBuyHoldBps),
                      )
                      .map((b) => {
                        const edge = b.wf.outSampleBps - b.wf.outBuyHoldBps;
                        return (
                          <tr
                            key={b.symbol}
                            className={`border-t border-[var(--l-line)] ${b.symbol === symbol ? 'bg-[var(--l-cyan)]/5' : ''}`}
                          >
                            <td className="px-5 py-2">
                              <Link
                                href={`/backtest?symbol=${b.symbol}&feeBps=${String(feeBps)}`}
                                className="flex items-center gap-2 hover:text-[var(--l-cyan)]"
                              >
                                <AssetIcon src={marketLogo(b.symbol)} symbol={b.symbol} size={18} />
                                {b.symbol}
                              </Link>
                            </td>
                            <td className="py-2 text-[var(--l-dim)]">
                              {STRATEGIES.find((x) => x.id === b.wf.pick)?.name}
                            </td>
                            <td className={`py-2 text-right font-mono ${tone(b.wf.outSampleBps)}`}>
                              {pct(b.wf.outSampleBps)}
                            </td>
                            <td className={`py-2 text-right font-mono ${tone(b.wf.outBuyHoldBps)}`}>
                              {pct(b.wf.outBuyHoldBps)}
                            </td>
                            <td className={`py-2 pr-5 text-right font-mono ${tone(edge)}`}>
                              {pct(edge)}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
              <p className="border-t border-[var(--l-line)] px-5 py-3 text-xs text-[var(--l-dim)]">
                Default settings, {feeBps / 100}% fee per trade, unseen periods of{' '}
                {Math.min(...scored.map((b) => b.wf.outDays))}–
                {Math.max(...scored.map((b) => b.wf.outDays))} days (the second half of each
                market's history). A small sample of one period: a research result, not a promise or
                advice.
              </p>
            </section>
          ) : null}

          {/* Market picker */}
          <div className="mt-8 flex flex-wrap gap-2">
            {FEATURED_SYMBOLS.map((s) => (
              <Link
                key={s}
                href={href({ symbol: s })}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm ${
                  s === symbol
                    ? 'border-[var(--l-cyan)] bg-[var(--l-cyan)]/10 text-white'
                    : 'border-[var(--l-line)] text-[var(--l-dim)] hover:text-white'
                }`}
              >
                <AssetIcon src={marketLogo(s)} symbol={s} size={16} />
                {s}
              </Link>
            ))}
          </div>

          <div className="mt-6 grid gap-6 lg:grid-cols-[320px_1fr]">
            {/* Strategy and params */}
            <aside className="space-y-3">
              {STRATEGIES.map((s) => (
                <Link
                  key={s.id}
                  href={href({ strategy: s.id })}
                  className={`panel block p-4 transition-colors ${
                    s.id === strategy ? 'border-[var(--l-cyan)]' : 'hover:border-[var(--l-violet)]'
                  }`}
                >
                  <p className="flex items-center justify-between text-sm font-semibold">
                    {s.name}
                    <span className="hud-label">{s.family}</span>
                  </p>
                  <p className="mt-1 text-xs text-[var(--l-dim)]">{s.summary}</p>
                </Link>
              ))}
            </aside>

            <section className="space-y-6">
              <div className="panel p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="flex items-center gap-2 text-lg font-semibold">
                    <AssetIcon src={marketLogo(symbol)} symbol={symbol} size={24} />
                    {info?.name} on {symbol}
                    <span className="text-sm font-normal text-[var(--l-dim)]">{market?.name}</span>
                  </h2>
                  {pts.length > 0 ? (
                    <span className="text-xs text-[var(--l-dim)]">
                      {pts.length} oracle rounds ·{' '}
                      {new Date(pts[0]?.t ?? 0).toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                      })}{' '}
                      →{' '}
                      {new Date(pts.at(-1)?.t ?? 0).toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                      })}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 text-xs text-[var(--l-dim)]">Source: {info?.source}</p>

                <form action="/backtest" className="mt-4 flex flex-wrap items-end gap-3">
                  <input type="hidden" name="symbol" value={symbol} />
                  <input type="hidden" name="strategy" value={strategy} />
                  {Object.entries(info?.params ?? {}).map(([k, spec]) => (
                    <label key={k} className="text-xs text-[var(--l-dim)]">
                      {spec.label}
                      <input
                        name={`p_${k}`}
                        type="number"
                        min={spec.min}
                        max={spec.max}
                        defaultValue={params[k]}
                        className="mt-1 block w-28 rounded-md border border-[var(--l-line)] bg-black/30 px-2 py-1.5 text-sm text-white"
                      />
                    </label>
                  ))}
                  <label className="text-xs text-[var(--l-dim)]">
                    Fee per trade (bps)
                    <input
                      name="feeBps"
                      type="number"
                      min={0}
                      max={500}
                      defaultValue={feeBps}
                      className="mt-1 block w-28 rounded-md border border-[var(--l-line)] bg-black/30 px-2 py-1.5 text-sm text-white"
                    />
                  </label>
                  <button className="rounded-md bg-[var(--l-cyan)] px-4 py-2 text-sm font-semibold text-[#04060c] hover:bg-white">
                    Run backtest
                  </button>
                </form>

                {result && hold ? (
                  <>
                    <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
                      {[
                        ['Return', pct(result.returnBps), tone(result.returnBps)],
                        ['Buy and hold', pct(hold.returnBps), tone(hold.returnBps)],
                        [
                          'Max drawdown',
                          `-${(result.maxDrawdownBps / 100).toFixed(1)}%`,
                          'text-[var(--l-amber)]',
                        ],
                        ['Sharpe', (result.sharpeX100 / 100).toFixed(2), ''],
                        ['Trades won', `${result.wins} of ${result.roundTrips}`, ''],
                        ['Time in market', `${(result.exposureBps / 100).toFixed(0)}%`, ''],
                      ].map(([k, v, c]) => (
                        <div
                          key={k}
                          className="rounded-lg border border-[var(--l-line)] bg-black/20 p-3"
                        >
                          <dt className="hud-label">{k}</dt>
                          <dd className={`mt-1 font-mono text-lg whitespace-nowrap ${c ?? ''}`}>
                            {v}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    <div className="mt-6">
                      <EquityChart
                        strategy={result.equity}
                        benchmark={hold.equity}
                        trades={result.trades}
                        label={`${info?.name ?? strategy} on ${symbol} against buy and hold`}
                      />
                    </div>
                    <p className="mt-4 text-sm">
                      Signal now:{' '}
                      <span
                        className={
                          result.holdingNow ? 'text-[var(--l-green)]' : 'text-[var(--l-dim)]'
                        }
                      >
                        {result.holdingNow ? `hold ${symbol}` : 'stay in cash'}
                      </span>
                      .{' '}
                      <Link
                        href={`/go/vaults?symbol=${symbol}`}
                        className="text-[var(--l-cyan)] underline-offset-2 hover:underline"
                      >
                        Trade it in a vault with sealed limits →
                      </Link>
                    </p>
                  </>
                ) : (
                  <p className="mt-6 rounded-lg border border-[var(--l-line)] p-4 text-sm text-[var(--l-dim)]">
                    The history for {symbol} is still loading from the chain. Refresh in a minute.
                  </p>
                )}
              </div>

              {wf ? (
                <div className="panel p-5">
                  <p className="hud-label">Walk-forward on {symbol}</p>
                  <p className="mt-2 text-sm">
                    Chosen on data before{' '}
                    {new Date(wf.splitAt).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                    })}
                    :{' '}
                    <Link
                      href={href({ strategy: wf.pick })}
                      className="font-semibold text-[var(--l-cyan)] hover:underline"
                    >
                      {STRATEGIES.find((x) => x.id === wf.pick)?.name}
                    </Link>{' '}
                    ({pct(wf.inSampleBps)} there). On the next {wf.outDays} days, which it never
                    saw, it made{' '}
                    <span className={`font-mono font-semibold ${tone(wf.outSampleBps)}`}>
                      {pct(wf.outSampleBps)}
                    </span>{' '}
                    against{' '}
                    <span className={`font-mono ${tone(wf.outBuyHoldBps)}`}>
                      {pct(wf.outBuyHoldBps)}
                    </span>{' '}
                    for buy and hold.
                  </p>
                </div>
              ) : null}

              {ranking.length > 0 ? (
                <div className="panel overflow-x-auto p-5">
                  <h2 className="text-lg font-semibold">
                    All strategies on {symbol} (default settings)
                  </h2>
                  <table className="mt-4 w-full text-sm">
                    <thead className="text-left text-[var(--l-dim)]">
                      <tr>
                        <th className="py-2 font-normal">Strategy</th>
                        <th className="py-2 text-right font-normal">Return</th>
                        <th className="py-2 text-right font-normal">Max drawdown</th>
                        <th className="py-2 text-right font-normal">Sharpe</th>
                        <th className="py-2 text-right font-normal">Round trips</th>
                        <th className="py-2 text-right font-normal">Now</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ranking.map((r) => (
                        <tr key={r.strategy} className="border-t border-[var(--l-line)]">
                          <td className="py-2">
                            <Link
                              href={href({ strategy: r.strategy })}
                              className="hover:text-[var(--l-cyan)]"
                            >
                              {STRATEGIES.find((s) => s.id === r.strategy)?.name}
                            </Link>
                          </td>
                          <td className={`py-2 text-right font-mono ${tone(r.returnBps)}`}>
                            {pct(r.returnBps)}
                          </td>
                          <td className="py-2 text-right font-mono">
                            -{(r.maxDrawdownBps / 100).toFixed(1)}%
                          </td>
                          <td className="py-2 text-right font-mono">
                            {(r.sharpeX100 / 100).toFixed(2)}
                          </td>
                          <td className="py-2 text-right font-mono">{r.roundTrips}</td>
                          <td className="py-2 text-right">{r.holdingNow ? 'Hold' : 'Cash'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </section>
          </div>
        </main>
      </div>
    </AppShell>
  );
}
