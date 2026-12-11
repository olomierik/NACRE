import {
  FEATURED_SYMBOLS,
  MARKET_SEEDS,
  STRATEGIES,
  STRATEGY_IDS,
  compareStrategies,
  marketLogo,
  resolveParams,
  runBacktest,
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
  const strategy: StrategyId = STRATEGY_IDS.includes(sp.strategy as StrategyId)
    ? (sp.strategy as StrategyId)
    : 'sma_cross';
  const feeBps = Math.min(500, Math.max(0, Number(sp.feeBps ?? 10) || 0));
  const given: Record<string, number> = {};
  for (const [k, v] of Object.entries(sp)) {
    if (k.startsWith('p_') && v && /^\d{1,4}$/.test(v)) given[k.slice(2)] = Number(v);
  }
  const params = resolveParams(strategy, given);
  const info = STRATEGIES.find((s) => s.id === strategy);
  const market = MARKET_SEEDS.find((m) => m.symbol === symbol);

  const series = await marketSeries(symbol);
  const pts = series ? toPricePoints(series) : [];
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
                  {series ? (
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
                    <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                      {[
                        ['Return', pct(result.returnBps), tone(result.returnBps)],
                        ['Buy and hold', pct(hold.returnBps), tone(hold.returnBps)],
                        [
                          'Max drawdown',
                          `-${(result.maxDrawdownBps / 100).toFixed(1)}%`,
                          'text-[var(--l-amber)]',
                        ],
                        ['Sharpe', (result.sharpeX100 / 100).toFixed(2), ''],
                        ['Round trips', `${result.roundTrips} (${result.wins} won)`, ''],
                        ['Time in market', `${(result.exposureBps / 100).toFixed(0)}%`, ''],
                      ].map(([k, v, c]) => (
                        <div
                          key={k}
                          className="rounded-lg border border-[var(--l-line)] bg-black/20 p-3"
                        >
                          <dt className="hud-label">{k}</dt>
                          <dd className={`mt-1 font-mono text-lg ${c ?? ''}`}>{v}</dd>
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
                        href={`/go/vaults?strategy=${strategy}&symbol=${symbol}`}
                        className="text-[var(--l-cyan)] underline-offset-2 hover:underline"
                      >
                        Run it as a trading bot in a vault →
                      </Link>
                    </p>
                  </>
                ) : (
                  <p className="mt-6 rounded-lg border border-[var(--l-line)] p-4 text-sm text-[var(--l-dim)]">
                    The history for {symbol} is still loading from the chain. Refresh in a minute.
                  </p>
                )}
              </div>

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
