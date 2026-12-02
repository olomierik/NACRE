'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';

export interface BarPoint {
  /** Stable key, e.g. the bucket's ISO time. */
  key: string;
  /** Plot value (a display scale only; money stays exact in `valueLabel`). */
  value: number;
  valueLabel: string;
  /** Long label for the tooltip and table, e.g. "Dec 2, 14:00". */
  label: string;
  /** Short axis label, e.g. "14:00". */
  tick: string;
}

/** Round up to 1, 2, 2.5 or 5 × 10^k so gridlines land on readable numbers. */
export function niceMax(max: number): number {
  if (max <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(max));
  const f = max / exp;
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return step * exp;
}

/**
 * One-series bar chart (validated single hue, see docs/DESIGN.md "Charts"): thin bars
 * with 4px rounded data-ends on the baseline, a recessive grid, a hover tooltip per bar
 * with a hit target the full height of its slot, and a screen-reader table.
 */
export function BarChart({
  points,
  title,
  formatAxis,
  height = 200,
}: {
  points: BarPoint[];
  title: string;
  formatAxis: (v: number) => string;
  height?: number;
}) {
  const [active, setActive] = useState<number | null>(null);
  const top = niceMax(Math.max(0, ...points.map((p) => p.value)));
  const tickEvery = Math.max(1, Math.ceil(points.length / 6));
  const hovered = active === null ? null : points[active];
  const edge =
    active === null || points.length < 5
      ? 'mid'
      : active < points.length * 0.15
        ? 'start'
        : active >= points.length * 0.85
          ? 'end'
          : 'mid';

  return (
    <figure className="relative">
      <div className="flex gap-3">
        {/* Y axis: 0, half, top. */}
        <div
          className="relative w-14 shrink-0 text-right font-mono text-[11px] text-muted-foreground/70"
          style={{ height }}
          aria-hidden="true"
        >
          {[1, 0.5, 0].map((f) => (
            <span
              key={f}
              className="absolute right-0 -translate-y-1/2"
              style={{ top: `${String((1 - f) * 100)}%` }}
            >
              {formatAxis(top * f)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative" style={{ height }} aria-hidden="true">
            {[0, 0.5, 1].map((f) => (
              <div
                key={f}
                className={cn(
                  'absolute inset-x-0 border-t',
                  f === 1 ? 'border-white/15' : 'border-white/[0.06]',
                )}
                style={{ top: `${String(f * 100)}%` }}
              />
            ))}
            <div className="absolute inset-0 flex">
              {points.map((p, i) => (
                <div
                  key={p.key}
                  className="group relative flex h-full flex-1 items-end justify-center"
                  onMouseEnter={() => {
                    setActive(i);
                  }}
                  onMouseLeave={() => {
                    setActive(null);
                  }}
                >
                  {active === i && <div className="absolute inset-0 rounded-sm bg-white/[0.03]" />}
                  <div
                    className="relative w-[60%] max-w-6 rounded-t-[4px] bg-[var(--chart-1)] transition-opacity"
                    style={{
                      height: p.value > 0 ? `max(2px, ${String((p.value / top) * 100)}%)` : 0,
                      opacity: active === null || active === i ? 1 : 0.55,
                    }}
                  />
                </div>
              ))}
            </div>
            {hovered && active !== null && (
              <div
                className={cn(
                  // Inside the plot (top edge), so it never covers controls above the chart;
                  // pinned to the side near the edges so it can't overflow.
                  'pointer-events-none absolute top-1 z-10 rounded-md border border-white/10 bg-[oklch(0.19_0.006_265)] px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg',
                  edge === 'mid' && '-translate-x-1/2',
                  edge === 'end' && '-translate-x-full',
                )}
                style={{
                  left: `${String(((active + (edge === 'mid' ? 0.5 : edge === 'start' ? 0 : 1)) / points.length) * 100)}%`,
                }}
              >
                <div className="text-muted-foreground">{hovered.label}</div>
                <div className="mt-0.5 font-mono text-foreground">{hovered.valueLabel}</div>
              </div>
            )}
          </div>
          <div
            className="mt-2 flex font-mono text-[11px] text-muted-foreground/70"
            aria-hidden="true"
          >
            {points.map((p, i) => (
              <span key={p.key} className="flex-1 text-center">
                {i % tickEvery === 0 ? p.tick : ''}
              </span>
            ))}
          </div>
        </div>
      </div>
      <table className="sr-only">
        <caption>{title}</caption>
        <tbody>
          {points.map((p) => (
            <tr key={p.key}>
              <th scope="row">{p.label}</th>
              <td>{p.valueLabel}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
