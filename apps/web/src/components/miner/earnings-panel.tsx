'use client';

import { BarChart, type BarPoint } from '@/components/dashboard/bar-chart';
import { FormAlert } from '@/components/auth/form-bits';
import { Card, CardContent } from '@/components/ui/card';
import type { MinerEarnings } from '@/lib/miner';
import { formatMicros } from '@/lib/money';

const compact = new Intl.NumberFormat(undefined, { notation: 'compact' });
const dayShort = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const dayLong = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <Card>
      <CardContent>
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="mt-2 font-mono text-2xl tracking-tight">{value}</p>
        <p className="mt-1 text-xs text-muted-foreground/70">{note}</p>
      </CardContent>
    </Card>
  );
}

function dailyPoints(e: MinerEarnings): BarPoint[] {
  return e.daily.map((d) => {
    const date = new Date(`${d.date}T00:00:00Z`);
    return {
      key: d.date,
      // Display scale only; the exact amount is in valueLabel.
      value: Number(d.earnedMicros),
      valueLabel: formatMicros(d.earnedMicros),
      label: dayLong.format(date),
      tick: dayShort.format(date),
    };
  });
}

/** Earnings and traffic for the miner, from GET /api/miner/earnings. */
export function EarningsPanel({
  earnings,
  error,
}: {
  earnings: MinerEarnings | undefined;
  error: Error | null;
}) {
  if (error) return <FormAlert>{error.message}</FormAlert>;
  if (!earnings) return <div className="h-[140px]" />;
  const tokens = BigInt(earnings.last30d.inputTokens) + BigInt(earnings.last30d.outputTokens);
  return (
    <div className="mb-8 grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Earned · 30 days"
          value={formatMicros(earnings.last30d.earnedMicros)}
          note="After Erica CFO Labs’ network fee"
        />
        <Stat
          label="Earned · all time"
          value={formatMicros(earnings.allTimeMicros)}
          note="Paid out weekly in PRL"
        />
        <Stat
          label="Requests served · 30 days"
          value={earnings.last30d.requests.toLocaleString()}
          note={`${earnings.last30d.errors.toLocaleString()} ended in an error`}
        />
        <Stat
          label="Tokens · 30 days"
          value={compact.format(tokens)}
          note="Prompt and completion"
        />
      </div>
      <Card>
        <CardContent>
          <p className="mb-4 text-sm font-medium">Earnings per day (UTC)</p>
          <BarChart
            title="Earnings per day"
            points={dailyPoints(earnings)}
            formatAxis={(v) => formatMicros(BigInt(Math.round(v)))}
            height={160}
          />
        </CardContent>
      </Card>
    </div>
  );
}
