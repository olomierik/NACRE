'use client';

import { ActivityIcon, Loader2Icon } from 'lucide-react';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { CopyButton } from '@/components/copy-button';
import { BarChart, type BarPoint } from '@/components/dashboard/bar-chart';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { formatMicros } from '@/lib/money';
import { useRequestLog, useUsage } from '@/lib/queries';
import type {
  RequestLogEntry,
  RequestLogFilters,
  UsageMetrics,
  UsageRange,
  UsageSummary,
} from '@/lib/types';
import { cn } from '@/lib/utils';

const RANGES: { id: UsageRange; label: string }[] = [
  { id: '24h', label: '24 hours' },
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
];
type Metric = 'spend' | 'requests' | 'tokens';

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat();
const hourFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const hourLong = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
// Daily buckets are UTC days, so label them in UTC (no off-by-one around midnight).
const dayFmt = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const dayLong = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const timeFmt = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

const ms = (v: number | null) =>
  v === null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${String(v)} ms`;

function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex gap-1 rounded-lg border border-white/8 p-1"
    >
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => {
            onChange(o.id);
          }}
          className={cn(
            'rounded-md px-2.5 py-1 text-xs transition focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            value === o.id
              ? 'bg-white/[0.08] text-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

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

function seriesPoints(u: UsageSummary, metric: Metric): BarPoint[] {
  const hourly = u.bucketSeconds < 86_400;
  return u.series.map((p) => {
    const d = new Date(p.t);
    const tokens = p.inputTokens + p.outputTokens;
    return {
      key: p.t,
      // Plot scale only; the exact amount is in valueLabel.
      value:
        metric === 'spend' ? Number(p.spendMicros) : metric === 'requests' ? p.requests : tokens,
      valueLabel:
        metric === 'spend'
          ? formatMicros(p.spendMicros)
          : metric === 'requests'
            ? `${whole.format(p.requests)} requests${p.errors ? ` · ${whole.format(p.errors)} failed` : ''}`
            : `${whole.format(tokens)} tokens`,
      label: hourly ? hourLong.format(d) : dayLong.format(d),
      tick: hourly ? hourFmt.format(d) : dayFmt.format(d),
    };
  });
}

function Breakdown<T extends UsageMetrics>({
  title,
  rows,
  name,
  empty,
}: {
  title: string;
  rows: T[];
  name: (r: T) => ReactNode;
  empty: string;
}) {
  const total = rows.reduce((n, r) => n + BigInt(r.spendMicros), 0n);
  const maxReq = Math.max(1, ...rows.map((r) => r.requests));
  return (
    <Card className="min-w-0">
      <CardContent>
        <h3 className="text-sm font-semibold tracking-tight">{title}</h3>
        {rows.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">{empty}</p>
        ) : (
          <ul className="mt-4 space-y-3">
            {rows.slice(0, 8).map((r, i) => (
              <li key={i} className="text-sm">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate">{name(r)}</span>
                  <span className="shrink-0 font-mono text-xs">{formatMicros(r.spendMicros)}</span>
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="h-1.5 flex-1 rounded-full bg-white/[0.05]">
                    <div
                      className="h-full rounded-full bg-[var(--chart-1)]"
                      style={{ width: `${String((r.requests / maxReq) * 100)}%` }}
                    />
                  </div>
                  <span className="w-24 shrink-0 text-right font-mono text-[11px] text-muted-foreground">
                    {whole.format(r.requests)} req
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {rows.length > 0 && total > 0n && (
          <p className="mt-4 text-[11px] text-muted-foreground/70">Bars show request share.</p>
        )}
      </CardContent>
    </Card>
  );
}

const STATUS: Record<
  RequestLogEntry['status'],
  { label: string; variant: 'live' | 'destructive' | 'muted' }
> = {
  success: { label: 'OK', variant: 'live' },
  error: { label: 'Failed', variant: 'destructive' },
  client_closed: { label: 'Cancelled', variant: 'muted' },
};

function RequestLog({ models, keys }: { models: string[]; keys: { id: string; name: string }[] }) {
  const [filters, setFilters] = useState<RequestLogFilters>({});
  const log = useRequestLog(filters);
  const rows = log.data?.pages.flatMap((p) => p.data) ?? [];
  const select =
    'h-8 rounded-md border border-white/10 bg-transparent px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

  function set(k: keyof RequestLogFilters, v: string) {
    setFilters((f) =>
      Object.fromEntries(Object.entries({ ...f, [k]: v }).filter(([, value]) => Boolean(value))),
    );
  }

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-white/8 px-5 py-4">
        <div>
          <h2 className="font-semibold tracking-tight">Request log</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Metadata only — prompts and responses are never stored.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select
            aria-label="Filter by status"
            className={select}
            value={filters.status ?? ''}
            onChange={(e) => {
              set('status', e.target.value);
            }}
          >
            <option value="">All statuses</option>
            <option value="success">OK</option>
            <option value="error">Failed</option>
            <option value="client_closed">Cancelled</option>
          </select>
          <select
            aria-label="Filter by model"
            className={select}
            value={filters.model ?? ''}
            onChange={(e) => {
              set('model', e.target.value);
            }}
          >
            <option value="">All models</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by key"
            className={select}
            value={filters.key ?? ''}
            onChange={(e) => {
              set('key', e.target.value);
            }}
          >
            <option value="">All keys</option>
            {keys.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {log.isPending ? (
        <p className="px-5 py-8 text-sm text-muted-foreground">Loading…</p>
      ) : log.error ? (
        <div className="p-5">
          <FormAlert>{log.error.message}</FormAlert>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
          <ActivityIcon className="size-6 text-muted-foreground/60" />
          <p className="text-sm text-muted-foreground">No requests yet.</p>
          <Button asChild variant="outline" size="sm" className="mt-2">
            <Link href="/dashboard/playground">Send one from the playground</Link>
          </Button>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr className="border-b border-white/8">
                <th className="px-5 py-2.5 font-medium">Time</th>
                <th className="px-5 py-2.5 font-medium">Model</th>
                <th className="px-5 py-2.5 font-medium">Key</th>
                <th className="px-5 py-2.5 font-medium">Status</th>
                <th className="px-5 py-2.5 text-right font-medium">Tokens in / out</th>
                <th className="px-5 py-2.5 text-right font-medium">Latency</th>
                <th className="px-5 py-2.5 text-right font-medium">Charged</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-white/[0.04] last:border-0">
                  <td className="px-5 py-2.5 whitespace-nowrap text-muted-foreground">
                    <span title={r.requestId}>{timeFmt.format(new Date(r.createdAt))}</span>
                    <CopyButton
                      value={r.requestId}
                      label={`Copy request id ${r.requestId}`}
                      iconOnly
                      className="ml-1 px-1 py-0.5"
                    />
                  </td>
                  <td className="px-5 py-2.5">
                    <div className="font-mono text-xs">{r.model}</div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                      {r.provider ? r.provider.name : 'Not routed'}
                      {r.credential === 'byok' && ' · your key'}
                      {r.stream && ' · stream'}
                    </div>
                  </td>
                  <td className="px-5 py-2.5 whitespace-nowrap">
                    {r.key.name}
                    {r.key.prefix && (
                      <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                        {r.key.prefix}…
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-2.5">
                    <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
                    {r.errorCode && (
                      <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                        {r.errorCode}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-2.5 text-right font-mono text-xs whitespace-nowrap">
                    {whole.format(r.inputTokens)} / {whole.format(r.outputTokens)}
                    {r.usageEstimated && (
                      <span
                        className="ml-1 text-muted-foreground"
                        title="The provider sent no usage; tokens were estimated"
                      >
                        ≈
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-2.5 text-right font-mono text-xs whitespace-nowrap text-muted-foreground">
                    {ms(r.latencyMs)}
                  </td>
                  <td className="px-5 py-2.5 text-right font-mono text-xs whitespace-nowrap">
                    {formatMicros(r.priceMicros)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {log.hasNextPage && (
        <div className="border-t border-white/8 p-3 text-center">
          <Button
            variant="ghost"
            size="sm"
            disabled={log.isFetchingNextPage}
            onClick={() => void log.fetchNextPage()}
          >
            {log.isFetchingNextPage && <Loader2Icon className="animate-spin" />} Load more
          </Button>
        </div>
      )}
    </Card>
  );
}

export default function UsagePage() {
  const [range, setRange] = useState<UsageRange>('7d');
  const [metric, setMetric] = useState<Metric>('spend');
  const usage = useUsage(range);
  const u = usage.data;
  const t = u?.totals;
  const rangeLabel = RANGES.find((r) => r.id === range)?.label ?? '';

  return (
    <>
      <PageHeader
        title="Usage"
        description="Requests, tokens and spend across your keys and the playground."
        action={<Segmented label="Time range" options={RANGES} value={range} onChange={setRange} />}
      />
      {usage.error && <FormAlert>{usage.error.message}</FormAlert>}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Spend"
          // Exact, like Overview and Billing: flooring to cents is for balances, and here it
          // showed "$0.00" for real sub-cent spend.
          value={t ? formatMicros(t.spendMicros) : '—'}
          note={`Last ${rangeLabel}`}
        />
        <Stat
          label="Requests"
          value={t ? whole.format(t.requests) : '—'}
          note={
            t ? (t.errors ? `${whole.format(t.errors)} failed (not charged)` : 'No failures') : ''
          }
        />
        <Stat
          label="Tokens"
          value={t ? compact.format(t.inputTokens + t.outputTokens) : '—'}
          note={
            t ? `${compact.format(t.inputTokens)} in · ${compact.format(t.outputTokens)} out` : ''
          }
        />
        <Stat
          label="Latency · median"
          value={t ? ms(t.latencyP50Ms) : '—'}
          note={t ? `p95 ${ms(t.latencyP95Ms)} · first token ${ms(t.ttftP50Ms)}` : ''}
        />
      </div>

      <Card className="mt-6">
        <CardContent>
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold tracking-tight">
              {metric === 'spend' ? 'Spend' : metric === 'requests' ? 'Requests' : 'Tokens'}{' '}
              <span className="font-normal text-muted-foreground">
                per {u && u.bucketSeconds < 86_400 ? 'hour' : 'day (UTC)'}
              </span>
            </h2>
            <Segmented
              label="Chart metric"
              options={[
                { id: 'spend' as const, label: 'Spend' },
                { id: 'requests' as const, label: 'Requests' },
                { id: 'tokens' as const, label: 'Tokens' },
              ]}
              value={metric}
              onChange={setMetric}
            />
          </div>
          {u ? (
            <BarChart
              title={`${metric} per ${u.bucketSeconds < 86_400 ? 'hour' : 'day'}`}
              points={seriesPoints(u, metric)}
              formatAxis={(v) =>
                metric === 'spend' ? formatMicros(BigInt(Math.round(v))) : compact.format(v)
              }
            />
          ) : (
            <div className="h-[200px]" />
          )}
        </CardContent>
      </Card>

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Breakdown
          title="By model"
          rows={u?.byModel ?? []}
          name={(r) => <span className="font-mono text-xs">{r.model}</span>}
          empty="No requests in this period."
        />
        <Breakdown
          title="By key"
          rows={u?.byKey ?? []}
          name={(r) => (
            <>
              {r.key.name}
              {r.key.revoked && (
                <span className="ml-1.5 text-xs text-muted-foreground">(revoked)</span>
              )}
            </>
          )}
          empty="No requests in this period."
        />
        <Breakdown
          title="By provider"
          rows={u?.byProvider ?? []}
          name={(r) => (
            <>
              {r.provider?.name ?? 'Not routed'}
              <span className="ml-1.5 text-xs text-muted-foreground">
                {r.credential === 'byok' ? 'your key' : 'Erica CFO Labs key'}
              </span>
            </>
          )}
          empty="No requests in this period."
        />
      </div>

      <div className="mt-6">
        <RequestLog
          models={(u?.byModel ?? []).map((m) => m.model)}
          keys={(u?.byKey ?? []).map((k) => ({ id: k.key.id, name: k.key.name }))}
        />
      </div>
    </>
  );
}
