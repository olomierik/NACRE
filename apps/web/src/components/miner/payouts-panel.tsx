'use client';

import { formatPrl } from '@nacre/wallet-core';
import { ClockIcon } from 'lucide-react';
import { FormAlert } from '@/components/auth/form-bits';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import type { MinerPayouts, PayoutStatus } from '@/lib/miner';
import { formatMicros } from '@/lib/money';

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const dayFmt = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const timeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const STATUS: Record<
  PayoutStatus,
  { label: string; variant: 'live' | 'soon' | 'destructive' | 'muted' }
> = {
  pending: { label: 'Scheduled', variant: 'muted' },
  approved: { label: 'Approved', variant: 'soon' },
  broadcast: { label: 'Sent', variant: 'soon' },
  confirmed: { label: 'Confirmed', variant: 'live' },
  failed: { label: 'Not sent', variant: 'destructive' },
  excluded: { label: 'Held back', variant: 'muted' },
};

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

/** Unpaid balance, the next payout, any hold, and payout history (GET /api/miner/payouts). */
export function PayoutsPanel({
  payouts,
  error,
}: {
  payouts: MinerPayouts | undefined;
  error: Error | null;
}) {
  if (error) return <FormAlert>{error.message}</FormAlert>;
  if (!payouts) return null;
  const owed = BigInt(payouts.unpaidMicros);
  const min = BigInt(payouts.minPayoutMicros);
  const next = dayFmt.format(new Date(payouts.nextBatchAt));
  const heldPastNext =
    payouts.holdUntil !== null && new Date(payouts.holdUntil) > new Date(payouts.nextBatchAt);
  const note = !payouts.hasAddress
    ? 'Set a payout address to get paid'
    : owed < min
      ? `Paid once you reach ${formatMicros(min, { cents: true })}`
      : heldPastNext
        ? 'In the first batch after the hold ends'
        : `In the batch prepared ${next} (UTC)`;

  return (
    <section className="mb-8" aria-labelledby="payouts-heading">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="payouts-heading" className="font-semibold">
          Payouts
        </h2>
        <p className="text-xs text-muted-foreground">
          Paid weekly in PRL, at the PRL price on the day an admin approves the batch.
        </p>
      </div>
      {payouts.holdUntil && (
        <div
          role="status"
          className="mb-4 flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm"
        >
          <ClockIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <span>
            Your payout address changed recently. As a safety check, payouts resume on{' '}
            {timeFmt.format(new Date(payouts.holdUntil))}.
          </span>
        </div>
      )}
      <div className="mb-4 grid gap-4 sm:grid-cols-2">
        <Stat label="Unpaid earnings" value={formatMicros(owed)} note={note} />
        <Stat
          label="Next payout batch"
          value={next}
          note={`Minimum payout ${formatMicros(min, { cents: true })}`}
        />
      </div>
      {payouts.payouts.length > 0 && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr className="border-b border-white/8">
                  <th className="px-4 py-2.5 font-medium">Date</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 text-right font-medium">USD</th>
                  <th className="px-4 py-2.5 text-right font-medium">PRL</th>
                  <th className="px-4 py-2.5 text-right font-medium">PRL price</th>
                  <th className="px-4 py-2.5 font-medium">Transaction</th>
                </tr>
              </thead>
              <tbody className="[&>tr]:border-b [&>tr]:border-white/[0.04] [&>tr:last-child]:border-0">
                {payouts.payouts.map((p) => (
                  <tr key={p.id} data-testid="payout-row">
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      {dateFmt.format(new Date(p.createdAt))}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge variant={STATUS[p.status].variant}>{STATUS[p.status].label}</Badge>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs">
                      {formatMicros(p.amountMicros)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs">
                      {p.amountGrains ? formatPrl(BigInt(p.amountGrains)) : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs">
                      {p.usdMicrosPerPrl ? formatMicros(p.usdMicrosPerPrl) : '—'}
                    </td>
                    <td className="max-w-48 px-4 py-2.5 font-mono text-xs break-all text-muted-foreground">
                      {p.txid ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </section>
  );
}
