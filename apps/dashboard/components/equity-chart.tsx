/**
 * Equity curve of a backtest against buy-and-hold, as a static SVG (server-rendered).
 * Both lines are indexed to 100 at the start. Buys and sells are marked on the strategy line.
 */
export function EquityChart({
  strategy,
  benchmark,
  trades,
  label,
}: {
  strategy: { t: number; v: number }[];
  benchmark: { t: number; v: number }[];
  trades: { side: 'buy' | 'sell'; t: number }[];
  label: string;
}) {
  const W = 800;
  const H = 260;
  const P = { l: 44, r: 12, t: 12, b: 24 };
  const all = [...strategy, ...benchmark];
  if (all.length < 2) return null;
  const t0 = Math.min(...all.map((x) => x.t));
  const t1 = Math.max(...all.map((x) => x.t));
  const lo = Math.min(...all.map((x) => x.v));
  const hi = Math.max(...all.map((x) => x.v));
  const x = (t: number) => P.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - P.t - P.b);
  const path = (s: { t: number; v: number }[]) =>
    s.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const at = (t: number) => {
    let best = strategy[0];
    for (const p of strategy) if (p.t <= t) best = p;
    return best;
  };
  const ticks = [lo, (lo + hi) / 2, hi];
  const fmtDate = (t: number) =>
    new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={label}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} stroke="#1a2238" />
            <text x={P.l - 6} y={y(v) + 4} textAnchor="end" fontSize="10" fill="#8a93b2">
              {(v / 100).toFixed(0)}
            </text>
          </g>
        ))}
        <line
          x1={P.l}
          x2={W - P.r}
          y1={y(10_000)}
          y2={y(10_000)}
          stroke="#5b6487"
          strokeDasharray="3 4"
        />
        <path d={path(benchmark)} fill="none" stroke="#8a93b2" strokeWidth="1.5" opacity="0.8" />
        <path d={path(strategy)} fill="none" stroke="#22d3ee" strokeWidth="2" />
        {trades.map((tr) => {
          const p = at(tr.t);
          if (!p) return null;
          return (
            <circle
              key={`${tr.side}${tr.t}`}
              cx={x(p.t)}
              cy={y(p.v)}
              r="3.5"
              fill={tr.side === 'buy' ? '#34d399' : '#f87171'}
              stroke="#04060c"
            />
          );
        })}
        <text x={P.l} y={H - 6} fontSize="10" fill="#8a93b2">
          {fmtDate(t0)}
        </text>
        <text x={W - P.r} y={H - 6} fontSize="10" fill="#8a93b2" textAnchor="end">
          {fmtDate(t1)}
        </text>
      </svg>
      <figcaption className="mt-2 flex flex-wrap gap-4 text-xs text-[var(--l-dim)]">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 bg-[#22d3ee]" /> Strategy (after fees)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 bg-[#8a93b2]" /> Buy and hold
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block size-2 rounded-full bg-[#34d399]" /> Buy
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block size-2 rounded-full bg-[#f87171]" /> Sell
        </span>
        <span>Start = 100</span>
      </figcaption>
    </figure>
  );
}
