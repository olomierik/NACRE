import { STRATEGIES, marketLogo } from '@aetherpay/core';
import Link from 'next/link';
import { AssetIcon } from '@/components/asset-icon';
import { OracleTerminal, type TermLine } from '@/components/landing/oracle-terminal';
import {
  formatPrice,
  landingBoard,
  platformStats,
  type BoardMarket,
  type BoardPoint,
} from '@/lib/landing';
import { edgeBps, walkForwardBoard } from '@/lib/scoreboard';

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 90) return `${String(s)}s ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${String(m)}m ago`;
  return `${String(Math.round(m / 60))}h ago`;
}

function span(points: BoardPoint[]): string {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || last.t <= first.t) return '';
  const h = (last.t - first.t) / 3_600_000;
  return h < 1
    ? `${String(Math.round(h * 60))}m`
    : h < 48
      ? `${h.toFixed(1)}h`
      : `${String(Math.round(h / 24))}d`;
}

function change(points: BoardPoint[]): number | null {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || points.length < 2 || first.p === 0) return null;
  return ((last.p - first.p) / first.p) * 100;
}

function Spark({ points, up, id }: { points: BoardPoint[]; up: boolean; id: string }) {
  if (points.length < 2) return <div className="h-14" />;
  const w = 240;
  const h = 56;
  const t0 = points[0]?.t ?? 0;
  const t1 = points.at(-1)?.t ?? 1;
  const ps = points.map((p) => p.p);
  const min = Math.min(...ps);
  const max = Math.max(...ps);
  const range = max - min || 1;
  // x by time, so uneven oracle updates show as they happened.
  const xy = points.map(
    (p) =>
      `${(((p.t - t0) / (t1 - t0 || 1)) * w).toFixed(1)},${(h - 4 - ((p.p - min) / range) * (h - 8)).toFixed(1)}`,
  );
  const color = up ? '#34d399' : '#f87171';
  return (
    <svg
      viewBox={`0 0 ${String(w)} ${String(h)}`}
      className="h-14 w-full"
      preserveAspectRatio="none"
      aria-hidden
    >
      <defs>
        <linearGradient id={`g-${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.3" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon
        points={`0,${String(h)} ${xy.join(' ')} ${String(w)},${String(h)}`}
        fill={`url(#g-${id})`}
        className="fade-up"
      />
      <polyline
        points={xy.join(' ')}
        fill="none"
        stroke={color}
        strokeWidth="1.6"
        vectorEffect="non-scaling-stroke"
        pathLength={1000}
        className="draw"
      />
    </svg>
  );
}

function MarketCard({ m, i }: { m: BoardMarket; i: number }) {
  const c = change(m.history);
  const up = (c ?? 0) >= 0;
  return (
    <Link
      href={`/backtest?symbol=${m.symbol}`}
      title={`Chart and backtest ${m.symbol}`}
      className="panel fade-up group block p-4 transition-colors hover:border-[var(--l-cyan)]"
      style={{ animationDelay: `${String(i * 40)}ms` }}
    >
      <div className="flex items-center gap-3">
        <AssetIcon src={m.logo} symbol={m.symbol} size={32} />
        <div className="min-w-0 flex-1">
          <p className="font-mono text-sm font-semibold">{m.symbol}</p>
          <p className="truncate text-[11px] text-[var(--l-dim)]">{m.name}</p>
        </div>
        <span
          title={`Priced on ${m.chain.name}`}
          className="flex items-center gap-1 rounded-full border border-[var(--l-line)] px-1.5 py-0.5"
        >
          <AssetIcon src={m.chain.logo} symbol={m.chain.name} size={14} />
          <span className="font-mono text-[9px] text-[var(--l-dim)]">
            {m.chain.id === 4663 ? 'RH' : 'ARB'}
          </span>
        </span>
      </div>
      <div className="mt-3 flex items-baseline justify-between">
        <span className="font-mono text-lg tabular-nums">{formatPrice(m.price)}</span>
        {c !== null ? (
          <span
            className={`font-mono text-xs tabular-nums ${up ? 'text-[var(--l-green)]' : 'text-[var(--l-red)]'}`}
          >
            {up ? '▲' : '▼'} {Math.abs(c).toFixed(2)}%
          </span>
        ) : null}
      </div>
      <Spark points={m.history} up={up} id={m.symbol} />
      <div className="mt-1 flex justify-between font-mono text-[10px] text-[var(--l-dim)]">
        <span>
          {m.history.length} oracle {m.history.length === 1 ? 'update' : 'updates'}
          {m.history.length > 1 ? ` · ${span(m.history)}` : ''}
        </span>
        <span className="flex items-center gap-1">
          <span className="tick-flash inline-block size-1.5 rounded-full bg-[var(--l-green)]" />
          {ago(m.updatedAt)}
        </span>
      </div>
      <p className="mt-2 font-mono text-[10px] text-[var(--l-cyan)] opacity-70 transition-opacity group-hover:opacity-100">
        Chart &amp; backtest →
      </p>
    </Link>
  );
}

/** Scrolling strip of live Chainlink prices with logos. */
export async function LiveTicker() {
  const board = await landingBoard();
  if (board.length === 0) return null;
  const items = [...board, ...board];
  return (
    <div className="relative overflow-hidden border-y border-[var(--l-line)] bg-black/30 py-2">
      <div className="marquee gap-8 pr-8">
        {items.map((m, i) => {
          const c = change(m.history);
          return (
            <span
              key={`${m.symbol}-${String(i)}`}
              className="flex shrink-0 items-center gap-2 font-mono text-xs"
            >
              <AssetIcon src={m.logo} symbol={m.symbol} size={18} />
              <span className="text-[var(--l-text)]">{m.symbol}</span>
              <span className="tabular-nums text-[var(--l-dim)]">{formatPrice(m.price)}</span>
              {c !== null ? (
                <span className={c >= 0 ? 'text-[var(--l-green)]' : 'text-[var(--l-red)]'}>
                  {c >= 0 ? '+' : ''}
                  {c.toFixed(2)}%
                </span>
              ) : null}
            </span>
          );
        })}
      </div>
      <span className="hud-label absolute top-1/2 right-0 -translate-y-1/2 bg-[var(--l-bg)] px-3">
        Chainlink · on-chain
      </span>
    </div>
  );
}

/** Live chart cards: each line is the feed's actual last oracle updates. */
export async function MarketBoard({ limit }: { limit?: number } = {}) {
  const all = await landingBoard();
  const board = limit === undefined ? all : all.slice(0, limit);
  if (board.length === 0) {
    return (
      <p className="panel p-6 font-mono text-sm text-[var(--l-dim)]">
        The price feeds did not answer just now. Refresh in a moment.
      </p>
    );
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {board.map((m, i) => (
        <MarketCard key={m.symbol} m={m} i={i} />
      ))}
    </div>
  );
}

/** The hero terminal: real latestRoundData readings, typed out. */
export async function OracleReadout() {
  const board = await landingBoard();
  const pick = ['BTC', 'ETH', 'NVDA']
    .map((s) => board.find((m) => m.symbol === s))
    .filter((m): m is BoardMarket => m !== undefined);
  const lines: TermLine[] = [{ t: 'dim', text: '# live reads from Chainlink price feeds' }];
  for (const m of pick) {
    const chain = m.chain.name.toLowerCase().replace(' ', '-');
    lines.push(
      { t: 'cmd', text: `> ${chain}.call ${m.feed.slice(0, 10)}… latestRoundData()` },
      { t: 'out', text: `  ${m.symbol}/USD  ${formatPrice(m.price)}` },
      {
        t: 'dim',
        text: `  round ${m.roundId.slice(0, 6)}…${m.roundId.slice(-4)} · updated ${ago(m.updatedAt)}`,
      },
    );
  }
  lines.push({ t: 'ok', text: '✓ every order is checked against prices like these' });
  return <OracleTerminal lines={lines} title="oracle · live" />;
}

/** Real totals from the platform (aggregate counts only). */
export async function StatsStrip() {
  const s = await platformStats();
  if (!s) return null;
  const all: [string, number][] = [
    ['vaults sealed now', s.sealedVaults],
    ['agents', s.agents],
    ['orders checked', s.ordersChecked],
    ['orders refused', s.ordersRefused],
    ['loss-limit halts', s.halts],
    ['payments checked', s.paymentsChecked],
    ['payments blocked', s.paymentsDenied],
  ];
  // Real counts only; a strip of zeros says nothing, so it appears once there is activity.
  const items = all.filter(([, v]) => v > 0);
  if (items.length < 3) return null;
  return (
    <div className="flex flex-wrap gap-px overflow-hidden rounded-xl border border-[var(--l-line)] bg-[var(--l-line)]">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-[140px] flex-1 bg-[var(--l-bg)] px-4 py-3">
          <p className="font-mono text-xl tabular-nums">{v.toLocaleString('en-US')}</p>
          <p className="hud-label mt-0.5">{k}</p>
        </div>
      ))}
    </div>
  );
}

const pct = (bps: number) => `${bps >= 0 ? '+' : ''}${(bps / 100).toFixed(1)}%`;

/** Landing teaser: the walk-forward scoreboard's headline and its top markets. */
export async function ScoreboardTeaser() {
  const { rows } = await walkForwardBoard();
  if (rows.length < 5) return null;
  const beat = rows.filter((r) => edgeBps(r) > 0).length;
  const top = [...rows].sort((a, b) => edgeBps(b) - edgeBps(a)).slice(0, 4);
  return (
    <section className="mx-auto max-w-7xl px-6 pt-20">
      <div className="panel relative overflow-hidden p-7 md:p-10">
        <div
          aria-hidden
          className="pointer-events-none absolute -top-24 -right-24 size-72 rounded-full bg-[var(--l-cyan)]/10 blur-3xl"
        />
        <div className="grid gap-8 md:grid-cols-[1fr_1.2fr] md:items-center">
          <div>
            <p className="hud-label">Backtested, then tested again</p>
            <h2 className="mt-2 text-3xl font-semibold">
              Picked on old prices.{' '}
              <span className="bg-gradient-to-r from-[var(--l-cyan)] to-[var(--l-violet)] bg-clip-text text-transparent">
                Scored on prices it never saw.
              </span>
            </h2>
            <p className="mt-3 text-[var(--l-dim)]">
              Six classic strategies, run on each market&rsquo;s real Chainlink history. The best
              one on the first half is chosen, then judged only on the second half.
            </p>
            <div className="mt-6 flex items-end gap-3">
              <span className="font-mono text-6xl font-semibold text-[var(--l-cyan)] tabular-nums">
                {beat}
                <span className="text-3xl text-[var(--l-dim)]">/{rows.length}</span>
              </span>
              <span className="pb-2 text-sm text-[var(--l-dim)]">
                markets where the pick beat buy and hold
              </span>
            </div>
            <Link
              href="/backtest"
              className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[var(--l-cyan)] px-5 py-2.5 text-sm font-semibold text-[#04060c] hover:bg-white"
            >
              Open the backtester →
            </Link>
          </div>
          <ul className="grid gap-3 sm:grid-cols-2">
            {top.map((r) => (
              <li key={r.symbol}>
                <Link
                  href={`/backtest?symbol=${r.symbol}`}
                  className="block rounded-xl border border-[var(--l-line)] bg-black/30 p-4 transition-colors hover:border-[var(--l-cyan)]"
                >
                  <p className="flex items-center gap-2 font-semibold">
                    <AssetIcon src={marketLogo(r.symbol)} symbol={r.symbol} size={20} />
                    {r.symbol}
                    <span className="ml-auto truncate text-xs font-normal text-[var(--l-dim)]">
                      {STRATEGIES.find((x) => x.id === r.wf.pick)?.name}
                    </span>
                  </p>
                  <p className="mt-3 flex items-baseline justify-between font-mono text-sm">
                    <span
                      className={
                        r.wf.outSampleBps >= 0 ? 'text-[var(--l-green)]' : 'text-[var(--l-red)]'
                      }
                    >
                      {pct(r.wf.outSampleBps)}
                    </span>
                    <span className="text-[var(--l-dim)]">hold {pct(r.wf.outBuyHoldBps)}</span>
                  </p>
                  <p className="mt-1 text-xs text-[var(--l-dim)]">
                    edge <span className="text-[var(--l-cyan)]">{pct(edgeBps(r))}</span> over{' '}
                    {r.wf.outDays} unseen days
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        </div>
        <p className="mt-6 text-xs text-[var(--l-dim)]">
          One period, default settings, 0.1% fee per trade. Most of the edge came from stepping
          aside while prices fell. Past results do not predict future ones; not investment advice.
        </p>
      </div>
    </section>
  );
}
