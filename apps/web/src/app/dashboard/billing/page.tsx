'use client';

import { useQueryClient } from '@tanstack/react-query';
import { ExternalLinkIcon, Loader2Icon, LockKeyholeIcon, WalletIcon } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type SubmitEvent } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { formatCents, formatMicros, parseDollarsToCents } from '@/lib/money';
import {
  queryKeys,
  useBillingSummary,
  useLedger,
  useOpenBillingPortal,
  useStartSubscription,
  useStartTopUp,
} from '@/lib/queries';
import type { BillingSummary, LedgerType, Plan } from '@/lib/types';
import { cn } from '@/lib/utils';

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const dayFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

const LEDGER_LABELS: Record<LedgerType, string> = {
  topup: 'Top-up',
  usage: 'Usage',
  platform_fee: 'BYOK fee',
  subscription: 'Subscription',
  refund: 'Refund',
  miner_earning: 'Miner earning',
  payout: 'Payout',
  adjustment: 'Adjustment',
};

const PLAN_LABELS: Record<Plan, string> = { free: 'Free', pro: 'Pro', team: 'Team' };

/** Send the browser to a Stripe-hosted page. */
function goTo(url: string) {
  // Defence in depth: the API only ever returns Stripe https URLs.
  if (new URL(url).protocol !== 'https:') throw new Error('Unexpected redirect URL');
  window.location.assign(url);
}

function Stat({ label, value, note }: { label: string; value: string; note?: string | undefined }) {
  return (
    <Card>
      <CardContent>
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="mt-2 font-mono text-2xl tracking-tight">{value}</p>
        {note && <p className="mt-1 text-xs text-muted-foreground/70">{note}</p>}
      </CardContent>
    </Card>
  );
}

function TopUpCard({ summary }: { summary: BillingSummary }) {
  const { topupPresetsCents, topupMinCents, topupMaxCents, enabled } = summary.billing;
  const [selected, setSelected] = useState<number | 'custom'>(topupPresetsCents[1] ?? 2_500);
  const [custom, setCustom] = useState('');
  const topUp = useStartTopUp();

  const customCents = parseDollarsToCents(custom);
  const amountCents = selected === 'custom' ? customCents : selected;
  const outOfRange =
    amountCents !== null && (amountCents < topupMinCents || amountCents > topupMaxCents);

  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (amountCents === null || outOfRange) return;
    topUp.mutate(amountCents, {
      onSuccess: (r) => {
        goTo(r.url);
      },
    });
  }

  return (
    <Card>
      <CardContent>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div>
            <h2 className="font-semibold tracking-tight">Add credits</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Prepaid credits pay for requests on Erica CFO Labs’ provider keys. They don’t expire.
            </p>
          </div>
          <div role="radiogroup" aria-label="Top-up amount" className="flex flex-wrap gap-2">
            {topupPresetsCents.map((c) => (
              <Button
                key={c}
                type="button"
                role="radio"
                aria-checked={selected === c}
                variant="outline"
                className={cn('font-mono', selected === c && 'border-white/40 bg-white/[0.08]')}
                onClick={() => {
                  setSelected(c);
                }}
              >
                {formatCents(c)}
              </Button>
            ))}
            <Button
              type="button"
              role="radio"
              aria-checked={selected === 'custom'}
              variant="outline"
              className={cn(selected === 'custom' && 'border-white/40 bg-white/[0.08]')}
              onClick={() => {
                setSelected('custom');
              }}
            >
              Custom
            </Button>
          </div>
          {selected === 'custom' && (
            <div className="grid gap-1.5">
              <Input
                aria-label="Custom amount in US dollars"
                inputMode="decimal"
                placeholder={`Amount in USD (${formatCents(topupMinCents)}–${formatCents(topupMaxCents)})`}
                autoFocus
                value={custom}
                onChange={(e) => {
                  setCustom(e.target.value);
                }}
                className="max-w-xs font-mono"
              />
              {custom !== '' && customCents === null && (
                <p className="text-xs text-destructive">Enter an amount like 40 or 40.50.</p>
              )}
            </div>
          )}
          {outOfRange && (
            <p className="text-xs text-destructive">
              Top-ups must be between {formatCents(topupMinCents)} and {formatCents(topupMaxCents)}.
            </p>
          )}
          {topUp.error && <FormAlert>{topUp.error.message}</FormAlert>}
          <div className="flex flex-wrap items-center gap-4">
            <Button
              type="submit"
              variant="nacre"
              disabled={!enabled || amountCents === null || outOfRange || topUp.isPending}
            >
              {topUp.isPending && <Loader2Icon className="animate-spin" />}
              {amountCents !== null && !outOfRange
                ? `Pay ${formatCents(amountCents)} with Stripe`
                : 'Pay with Stripe'}
            </Button>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <LockKeyholeIcon className="size-3.5" /> Card details are entered on Stripe’s page and
              never reach our servers.
            </p>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function PlanCard({ summary }: { summary: BillingSummary }) {
  const subscribe = useStartSubscription();
  const portal = useOpenBillingPortal();
  const { plans, enabled } = summary.billing;
  const paid = summary.plan !== 'free';
  const error = subscribe.error ?? portal.error;

  return (
    <Card>
      <CardContent className="grid gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-semibold tracking-tight">Plan</h2>
          <Badge variant={paid ? 'live' : 'muted'}>{PLAN_LABELS[summary.plan]}</Badge>
          {summary.subscriptionStatus === 'past_due' && (
            <Badge variant="soon">Payment overdue</Badge>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {paid && summary.currentPeriodEnd
            ? `Renews or ends on ${dayFmt.format(new Date(summary.currentPeriodEnd))}. Change, cancel or update your card in the Stripe billing portal.`
            : 'Plans change the platform fee and included requests for traffic on your own provider keys. Prices and terms are shown on Stripe’s checkout page before you pay.'}
        </p>
        {error && <FormAlert>{error.message}</FormAlert>}
        <div className="flex flex-wrap gap-2">
          {!paid &&
            (['pro', 'team'] as const).map((p) => (
              <Button
                key={p}
                variant={p === 'pro' ? 'nacre' : 'outline'}
                disabled={!enabled || !plans[p] || subscribe.isPending}
                onClick={() => {
                  subscribe.mutate(p, {
                    onSuccess: (r) => {
                      goTo(r.url);
                    },
                  });
                }}
              >
                {subscribe.isPending && subscribe.variables === p && (
                  <Loader2Icon className="animate-spin" />
                )}
                Upgrade to {PLAN_LABELS[p]}
                {!plans[p] && <Badge variant="soon">Soon</Badge>}
              </Button>
            ))}
          <Button
            variant="outline"
            disabled={!enabled || portal.isPending}
            onClick={() => {
              portal.mutate(undefined, {
                onSuccess: (r) => {
                  goTo(r.url);
                },
              });
            }}
          >
            {portal.isPending ? <Loader2Icon className="animate-spin" /> : <ExternalLinkIcon />}
            Invoices &amp; payment methods
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function LedgerTable() {
  const ledger = useLedger();
  const rows = ledger.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <Card className="overflow-hidden">
      <div className="border-b border-white/8 px-5 py-4">
        <h2 className="font-semibold tracking-tight">Transactions</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Every credit and charge, newest first. Entries are never edited — corrections appear as
          new rows.
        </p>
      </div>
      {ledger.isPending ? (
        <p className="px-5 py-8 text-sm text-muted-foreground">Loading…</p>
      ) : ledger.error ? (
        <div className="p-5">
          <FormAlert>{ledger.error.message}</FormAlert>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
          <WalletIcon className="size-6 text-muted-foreground/60" />
          <p className="text-sm text-muted-foreground">No transactions yet.</p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr className="border-b border-white/8">
                <th className="px-5 py-2.5 font-medium">Date</th>
                <th className="px-5 py-2.5 font-medium">Type</th>
                <th className="px-5 py-2.5 font-medium">Description</th>
                <th className="px-5 py-2.5 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-white/[0.04] last:border-0">
                  <td className="px-5 py-2.5 whitespace-nowrap text-muted-foreground">
                    {dateFmt.format(new Date(r.createdAt))}
                  </td>
                  <td className="px-5 py-2.5 whitespace-nowrap">{LEDGER_LABELS[r.type]}</td>
                  <td className="max-w-80 truncate px-5 py-2.5 font-mono text-xs text-muted-foreground">
                    {r.description ?? '—'}
                  </td>
                  <td
                    className={cn(
                      'px-5 py-2.5 text-right font-mono whitespace-nowrap',
                      r.amountMicros.startsWith('-') ? 'text-foreground' : 'text-success',
                    )}
                  >
                    {formatMicros(r.amountMicros, { signed: true })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {ledger.hasNextPage && (
        <div className="border-t border-white/8 p-3 text-center">
          <Button
            variant="ghost"
            size="sm"
            disabled={ledger.isFetchingNextPage}
            onClick={() => void ledger.fetchNextPage()}
          >
            {ledger.isFetchingNextPage && <Loader2Icon className="animate-spin" />} Load more
          </Button>
        </div>
      )}
    </Card>
  );
}

/** Banner for the return from Stripe; credits land when the webhook arrives, so poll briefly. */
function ReturnBanner() {
  const params = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const checkout = params.get('checkout');
  const subscription = params.get('subscription');
  const success = checkout === 'success' || subscription === 'success';

  useEffect(() => {
    if (!success) return;
    let n = 0;
    const timer = setInterval(() => {
      n += 1;
      void qc.invalidateQueries({ queryKey: queryKeys.billing });
      void qc.invalidateQueries({ queryKey: queryKeys.ledger });
      if (n >= 10) clearInterval(timer);
    }, 3_000);
    return () => {
      clearInterval(timer);
    };
  }, [success, qc]);

  if (!checkout && !subscription) return null;
  const dismiss = () => {
    router.replace('/dashboard/billing');
  };
  return (
    <div className="mb-6 flex items-start gap-3">
      <div className="flex-1">
        {success ? (
          <FormAlert kind="success">
            {checkout === 'success'
              ? 'Payment received. Your credits appear here as soon as Stripe confirms it — usually within seconds.'
              : 'Subscription started. Your plan updates here as soon as Stripe confirms it.'}
          </FormAlert>
        ) : (
          <FormAlert>Checkout was cancelled. You haven’t been charged.</FormAlert>
        )}
      </div>
      <Button variant="ghost" size="sm" onClick={dismiss}>
        Dismiss
      </Button>
    </div>
  );
}

export default function BillingPage() {
  const summary = useBillingSummary();
  const s = summary.data;
  const available = s ? BigInt(s.balanceMicros) - BigInt(s.heldMicros) : null;

  return (
    <>
      <PageHeader
        title="Billing"
        description="Prepaid credits, your plan, and every transaction on your account."
      />
      <Suspense fallback={null}>
        <ReturnBanner />
      </Suspense>

      {summary.error && <FormAlert>{summary.error.message}</FormAlert>}
      {s && !s.billing.enabled && (
        <div className="mb-6">
          <FormAlert>
            Payments aren’t switched on for this server yet, so top-ups and plans are unavailable.
          </FormAlert>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        <Stat
          label="Credit balance"
          value={s ? formatMicros(s.balanceMicros, { cents: true }) : '—'}
          note={
            s && available !== null && BigInt(s.heldMicros) > 0n
              ? `${formatMicros(available, { cents: true })} available · ${formatMicros(s.heldMicros)} reserved for requests in flight`
              : 'Available for requests on Erica CFO Labs’ provider keys'
          }
        />
        <Stat
          label="Spend · last 30 days"
          value={s ? formatMicros(s.spend30dMicros) : '—'}
          note={s ? `${s.requests30d.toLocaleString()} requests` : undefined}
        />
        <Stat
          label="Spend · last 24 hours"
          value={s ? formatMicros(s.spend24hMicros) : '—'}
          note={s ? `${s.requests24h.toLocaleString()} requests` : undefined}
        />
      </div>

      {s && (
        <div className="mt-6 grid gap-6 lg:grid-cols-[1.3fr_1fr] [&>*]:min-w-0">
          <TopUpCard summary={s} />
          <PlanCard summary={s} />
        </div>
      )}

      <div className="mt-6">
        <LedgerTable />
      </div>
    </>
  );
}
