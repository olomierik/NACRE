/**
 * Ranked horizontal bars, one series: label row, thin bar, value at the tip. Single
 * series, so no legend; the card title says what is measured. Values are text (not
 * color-only) and the native title attribute gives a hover readout.
 */
export interface BarItem {
  label: string;
  value: number;
  display: string;
  detail?: string;
}

/**
 * `tone="money"` uses the money-out series color; `tone="count"` a neutral ink, so counts
 * (denials) are not mistaken for spend.
 */
export function BarList({
  items,
  empty,
  tone = 'money',
}: {
  items: BarItem[];
  empty: string;
  tone?: 'money' | 'count';
}) {
  if (items.length === 0)
    return <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>;
  const max = Math.max(...items.map((i) => i.value), 0) || 1;
  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <li
          key={item.label}
          title={
            item.detail
              ? `${item.label}: ${item.display} (${item.detail})`
              : `${item.label}: ${item.display}`
          }
        >
          <div className="mb-1 flex justify-between gap-3 text-sm">
            <span className="truncate">{item.label}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{item.display}</span>
          </div>
          <div className="h-2 w-full">
            <div
              className={`h-2 rounded-r ${tone === 'money' ? 'bg-series-out' : 'bg-muted-foreground/60'}`}
              style={{ width: `${String(Math.max(1, (item.value / max) * 100))}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function StatTile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
