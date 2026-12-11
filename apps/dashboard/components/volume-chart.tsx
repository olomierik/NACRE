'use client';

/**
 * Settled volume per day: two series (spent = money out, earned = money in) as paired
 * columns on one USD axis. Validated palette slots 1-2 (blue/orange); legend for
 * identity, hover tooltip per day, and a table view (orange is under 3:1 on light).
 */
import { useState } from 'react';

export interface VolumePoint {
  day: string;
  out: number; // USD
  in: number; // USD
}

const W = 720;
const H = 220;
const M = { top: 12, right: 8, bottom: 26, left: 52 };

/** Axis step from the 1-2-2.5-5 family, so ticks read $0, $0.50, $1.00 ... */
function niceStep(raw: number): number {
  if (raw <= 0) return 0.25;
  const exp = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp;
}

function fmtUsd(v: number): string {
  if (v === 0) return '$0';
  if (v >= 1 && Number.isInteger(v)) return `$${v.toLocaleString('en-US')}`;
  if (v >= 10_000) return `$${(v / 1000).toLocaleString('en-US', { maximumFractionDigits: 0 })}K`;
  if (v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Column path with 4px rounded data end, square at the baseline. */
function column(x: number, y: number, w: number, h: number): string {
  if (h <= 0) return '';
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

export function VolumeChart({ data }: { data: VolumePoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const plotW = W - M.left - M.right;
  const plotH = H - M.top - M.bottom;
  const peak = Math.max(...data.map((d) => Math.max(d.out, d.in)), 0);
  const step = niceStep(peak / 4);
  const max = Math.max(step, Math.ceil(peak / step) * step);
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
  const band = plotW / data.length;
  const barW = Math.min(12, Math.max(2, (band - 6) / 2));
  const y = (v: number) => M.top + plotH - (v / max) * plotH;
  const hovered = hover === null ? undefined : data[hover];
  const empty = data.every((d) => d.out === 0 && d.in === 0);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4 text-xs text-muted-foreground" aria-label="Legend">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-series-out" /> Spent by agents
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-series-in" /> Earned by endpoints
          </span>
        </div>
        <button
          type="button"
          className="text-xs text-muted-foreground underline-offset-2 hover:underline"
          onClick={() => {
            setShowTable((s) => !s);
          }}
        >
          {showTable ? 'Show chart' : 'Show table'}
        </button>
      </div>

      {showTable ? (
        <div className="max-h-64 overflow-y-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1">Day (UTC)</th>
                <th className="py-1 text-right">Spent</th>
                <th className="py-1 text-right">Earned</th>
              </tr>
            </thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.day} className="border-t">
                  <td className="py-1">{d.day}</td>
                  <td className="py-1 text-right">{fmtUsd(d.out)}</td>
                  <td className="py-1 text-right">{fmtUsd(d.in)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative">
          <svg
            viewBox={`0 0 ${String(W)} ${String(H)}`}
            className="h-auto w-full"
            role="img"
            aria-label="Daily settled volume, last 30 days"
            onMouseLeave={() => {
              setHover(null);
            }}
          >
            {ticks.map((t) => (
              <g key={t}>
                <line
                  x1={M.left}
                  x2={W - M.right}
                  y1={y(t)}
                  y2={y(t)}
                  stroke="var(--chart-grid)"
                  strokeWidth={1}
                />
                <text
                  x={M.left - 8}
                  y={y(t)}
                  dy="0.32em"
                  textAnchor="end"
                  fontSize={11}
                  fill="var(--muted-foreground)"
                >
                  {fmtUsd(t)}
                </text>
              </g>
            ))}
            {data.map((d, i) => {
              const x0 = M.left + i * band + (band - (barW * 2 + 2)) / 2;
              return (
                <g key={d.day} opacity={hover === null || hover === i ? 1 : 0.45}>
                  <path
                    d={column(x0, y(d.out), barW, M.top + plotH - y(d.out))}
                    fill="var(--series-out)"
                  />
                  <path
                    d={column(x0 + barW + 2, y(d.in), barW, M.top + plotH - y(d.in))}
                    fill="var(--series-in)"
                  />
                  {i % 5 === 0 || i === data.length - 1 ? (
                    <text
                      x={M.left + i * band + band / 2}
                      y={H - 8}
                      textAnchor="middle"
                      fontSize={11}
                      fill="var(--muted-foreground)"
                    >
                      {d.day.slice(5)}
                    </text>
                  ) : null}
                  {/* Hit target: the whole day band, larger than the marks. */}
                  <rect
                    x={M.left + i * band}
                    y={M.top}
                    width={band}
                    height={plotH}
                    fill="transparent"
                    onMouseEnter={() => {
                      setHover(i);
                    }}
                    onFocus={() => {
                      setHover(i);
                    }}
                    tabIndex={0}
                    aria-label={`${d.day}: spent ${fmtUsd(d.out)}, earned ${fmtUsd(d.in)}`}
                  />
                </g>
              );
            })}
            <line
              x1={M.left}
              x2={W - M.right}
              y1={M.top + plotH}
              y2={M.top + plotH}
              stroke="var(--muted-foreground)"
              strokeOpacity={0.4}
            />
          </svg>
          {empty ? (
            <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
              No settled payments in the last 30 days
            </p>
          ) : null}
          {hovered && hover !== null ? (
            <div
              className="pointer-events-none absolute top-2 rounded-md border bg-card px-3 py-2 text-xs shadow-md"
              style={{
                left: `${String(((M.left + hover * band + band / 2) / W) * 100)}%`,
                transform:
                  hover > data.length / 2 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)',
              }}
            >
              <p className="font-medium">{hovered.day}</p>
              <p className="mt-1 flex items-center gap-1.5">
                <span className="size-2 rounded-sm bg-series-out" /> Spent {fmtUsd(hovered.out)}
              </p>
              <p className="flex items-center gap-1.5">
                <span className="size-2 rounded-sm bg-series-in" /> Earned {fmtUsd(hovered.in)}
              </p>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
