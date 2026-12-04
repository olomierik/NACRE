'use client';

import { formatPrl } from '@nacre/wallet-core';
import { Loader2Icon } from 'lucide-react';
import { useState } from 'react';
import { AdminGate, DataTable, Td, Th } from '@/components/admin/admin-bits';
import { FormAlert } from '@/components/auth/form-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  type AdminPayoutBatch,
  type AdminPayouts,
  type PayoutBatchStatus,
  useAdminMutation,
  useAdminPayoutBatch,
  useAdminPayouts,
} from '@/lib/admin';
import { formatMicros, microsToGrains, parseUsdToMicros } from '@/lib/money';

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const dayFmt = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

const OPEN: PayoutBatchStatus[] = ['draft', 'approved', 'signing', 'broadcast'];
const batchVariant = (s: string) =>
  s === 'confirmed'
    ? 'live'
    : s === 'failed'
      ? 'destructive'
      : s === 'cancelled' || s === 'excluded'
        ? 'muted'
        : 'soon';
const prl = (grains: string | bigint | null) =>
  grains === null ? '—' : `${formatPrl(BigInt(grains))} PRL`;

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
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

const HISTORY_LABELS: Record<string, string> = {
  'payout.batch_prepared': 'Prepared',
  'payout.batch_approved': 'Approved',
  'payout.batch_cancelled': 'Cancelled',
  'payout.batch_claimed': 'Picked up by the signer',
  'payout.batch_broadcast': 'Transaction broadcast',
  'payout.batch_confirmed': 'Confirmed on chain',
  'payout.batch_failed': 'Failed; balances returned',
};

function ApproveForm({
  batch,
  payouts,
  excluded,
}: {
  batch: AdminPayoutBatch;
  payouts: AdminPayouts;
  excluded: Set<string>;
}) {
  const [rate, setRate] = useState('');
  const [open, setOpen] = useState(false);
  const approve = useAdminMutation((v: { usdPerPrl: string; exclude: string[] }) => ({
    method: 'POST',
    path: `/api/admin/payouts/${batch.id}/approve`,
    body: v,
  }));
  const cancel = useAdminMutation(() => ({
    method: 'POST',
    path: `/api/admin/payouts/${batch.id}/cancel`,
  }));
  const rateMicros = parseUsdToMicros(rate);
  const included = batch.payouts.filter((p) => !excluded.has(p.id));
  const usd = included.reduce((s, p) => s + BigInt(p.amountMicros), 0n);
  const grains =
    rateMicros === null
      ? null
      : included.reduce((s, p) => s + microsToGrains(BigInt(p.amountMicros), rateMicros), 0n);
  const spendable = payouts.hotWallet ? BigInt(payouts.hotWallet.spendableGrains) : null;
  const short = grains !== null && spendable !== null && grains > spendable;

  return (
    <div className="mt-5 grid gap-3 border-t border-white/[0.06] pt-5">
      {(approve.error ?? cancel.error) && (
        <FormAlert>{(approve.error ?? cancel.error)?.message}</FormAlert>
      )}
      {!payouts.config.configured && (
        <FormAlert>
          The payout signer is not configured (PAYOUT_SIGNER_TOKEN and PAYOUT_BATCH_SIGNING_KEY), so
          this batch can’t be approved yet.
        </FormAlert>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="usd-per-prl">PRL price (USD per 1 PRL)</Label>
          <Input
            id="usd-per-prl"
            className="w-44 font-mono"
            inputMode="decimal"
            placeholder="0.25"
            value={rate}
            onChange={(e) => {
              setRate(e.target.value);
            }}
          />
        </div>
        <div className="pb-2 text-sm">
          {included.length} payout{included.length === 1 ? '' : 's'} · {formatMicros(usd)}
          {grains !== null && (
            <>
              {' '}
              = <span className="font-mono">{prl(grains)}</span>
            </>
          )}
        </div>
      </div>
      {short && (
        <FormAlert>
          The hot wallet has {prl(spendable)} spendable, less than this batch. Fund it first or the
          signer will refuse the batch.
        </FormAlert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="nacre"
          disabled={rateMicros === null || included.length === 0 || !payouts.config.configured}
          onClick={() => {
            approve.reset();
            setOpen(true);
          }}
        >
          Review and approve
        </Button>
        <Button
          variant="ghost"
          className="text-muted-foreground hover:text-destructive"
          disabled={cancel.isPending}
          onClick={() => {
            cancel.mutate(undefined);
          }}
        >
          Cancel batch
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Approve this payout?</DialogTitle>
            <DialogDescription>
              {included.length === 1 ? '1 miner gets' : `${String(included.length)} miners get`}{' '}
              {grains !== null ? prl(grains) : ''} for {formatMicros(usd)} of earnings, at{' '}
              {rateMicros !== null ? formatMicros(rateMicros) : ''} per PRL.{' '}
              {included.length === 1 ? 'Their balance is' : 'Their balances are'} debited now and
              the payout signer sends the transaction.
            </DialogDescription>
          </DialogHeader>
          {approve.error && <FormAlert>{approve.error.message}</FormAlert>}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Back</Button>
            </DialogClose>
            <Button
              variant="nacre"
              disabled={approve.isPending}
              onClick={() => {
                approve.mutate(
                  { usdPerPrl: rate.trim(), exclude: [...excluded] },
                  {
                    onSuccess: () => {
                      setOpen(false);
                    },
                  },
                );
              }}
            >
              {approve.isPending && <Loader2Icon className="animate-spin" />} Approve payout
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function BatchDetail({ id, payouts }: { id: string; payouts: AdminPayouts }) {
  const batch = useAdminPayoutBatch(id);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  if (batch.error) return <FormAlert>{batch.error.message}</FormAlert>;
  if (!batch.data) {
    return <Loader2Icon className="mx-auto mt-6 size-5 animate-spin" aria-label="Loading batch" />;
  }
  const b = batch.data;
  const draft = b.status === 'draft';

  return (
    <Card className="mt-6 p-5" data-testid="batch-detail">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">Batch of {dateFmt.format(new Date(b.createdAt))}</h2>
        <Badge variant={batchVariant(b.status)}>{b.status}</Badge>
      </div>
      {b.failureReason && <p className="mt-2 text-sm text-destructive">{b.failureReason}</p>}
      {b.txid && (
        <p className="mt-2 font-mono text-xs break-all text-muted-foreground">
          tx {b.txid}
          {b.feeGrains && ` · fee ${prl(b.feeGrains)}`}
        </p>
      )}

      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr className="border-b border-white/8">
              {draft && <th className="px-3 py-2 font-medium">Pay</th>}
              <th className="px-3 py-2 font-medium">Miner</th>
              <th className="px-3 py-2 font-medium">Address</th>
              <th className="px-3 py-2 text-right font-medium">USD</th>
              <th className="px-3 py-2 text-right font-medium">PRL</th>
              <th className="px-3 py-2 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="[&>tr]:border-b [&>tr]:border-white/[0.04] [&>tr:last-child]:border-0">
            {b.payouts.map((p) => (
              <tr key={p.id}>
                {draft && (
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={`Pay ${p.minerName}`}
                      className="size-4 accent-nacre-lilac"
                      checked={!excluded.has(p.id)}
                      onChange={(e) => {
                        const next = new Set(excluded);
                        if (e.target.checked) next.delete(p.id);
                        else next.add(p.id);
                        setExcluded(next);
                      }}
                    />
                  </td>
                )}
                <td className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1.5 font-medium">
                    {p.minerName}
                    {p.firstPayout && <Badge variant="soon">First payout</Badge>}
                  </div>
                  <div className="text-xs text-muted-foreground">{p.email}</div>
                </td>
                <td className="max-w-56 px-3 py-2 font-mono text-[11px] break-all text-muted-foreground">
                  {p.address}
                </td>
                <td className="px-3 py-2 text-right font-mono text-xs">
                  {formatMicros(p.amountMicros)}
                </td>
                <td className="px-3 py-2 text-right font-mono text-xs">{prl(p.amountGrains)}</td>
                <td className="px-3 py-2">
                  <Badge variant={batchVariant(p.status)}>{p.status}</Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {b.payouts.some((p) => p.firstPayout) && draft && (
        <p className="mt-3 text-xs text-muted-foreground">
          First payouts go to addresses Erica CFO Labs has never paid. Check them before approving.
        </p>
      )}

      {draft && <ApproveForm batch={b} payouts={payouts} excluded={excluded} />}

      {b.history.length > 0 && (
        <div className="mt-5 border-t border-white/[0.06] pt-4">
          <p className="mb-2 text-sm font-medium">Audit trail</p>
          <ul className="grid gap-1 text-sm">
            {b.history.map((h, i) => (
              <li key={i} className="flex gap-3">
                <span className="w-40 shrink-0 text-xs text-muted-foreground">
                  {timeFmt.format(new Date(h.createdAt))}
                </span>
                <span>{HISTORY_LABELS[h.action] ?? h.action}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

export default function AdminPayoutsPage() {
  const payouts = useAdminPayouts();
  const [selected, setSelected] = useState<string | null>(null);
  const prepare = useAdminMutation(() => ({ method: 'POST', path: '/api/admin/payouts' }));
  const data = payouts.data;
  const openBatch = data?.batches.find((b) => OPEN.includes(b.status));
  const shown = selected ?? openBatch?.id ?? null;

  return (
    <>
      <PageHeader
        title="Payouts"
        description="Weekly PRL payouts to miners. You set the PRL price and approve each batch."
        action={
          <Button
            variant="outline"
            disabled={!data || openBatch !== undefined || prepare.isPending}
            onClick={() => {
              prepare.mutate(undefined);
            }}
          >
            {prepare.isPending && <Loader2Icon className="animate-spin" />} Prepare batch now
          </Button>
        }
      />
      <AdminGate error={payouts.error} pending={payouts.isPending}>
        {data && (
          <>
            {prepare.error && <FormAlert>{prepare.error.message}</FormAlert>}
            {prepare.data !== undefined &&
              (prepare.data as { data?: { created?: boolean } }).data?.created === false && (
                <p className="mb-4 text-sm text-muted-foreground">
                  No miner is due a payout right now.
                </p>
              )}
            <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Stat
                label="Hot wallet"
                value={data.hotWallet ? prl(data.hotWallet.spendableGrains) : 'Not set'}
                note={
                  data.hotWallet
                    ? `spendable of ${prl(data.hotWallet.totalGrains)}`
                    : 'Set PAYOUT_HOT_WALLET_ADDRESSES to see its balance'
                }
              />
              <Stat
                label="Next batch"
                value={dayFmt.format(new Date(data.config.nextBatchAt))}
                note="Prepared automatically (UTC)"
              />
              <Stat
                label="Minimum payout"
                value={formatMicros(data.config.minPayoutMicros, { cents: true })}
                note={`New addresses wait ${String(data.config.addressHoldHours)} h`}
              />
              <Stat
                label="Signer"
                value={data.config.configured ? 'Ready' : 'Not configured'}
                note={`Confirmed after ${String(data.config.confirmations)} blocks`}
              />
            </div>

            <DataTable
              head={
                <>
                  <Th>Prepared</Th>
                  <Th>Status</Th>
                  <Th right>Payouts</Th>
                  <Th right>USD</Th>
                  <Th right>PRL</Th>
                  <Th right>PRL price</Th>
                  <Th />
                </>
              }
            >
              {data.batches.map((b) => (
                <tr key={b.id} className={b.id === shown ? 'bg-white/[0.03]' : undefined}>
                  <Td>{dateFmt.format(new Date(b.createdAt))}</Td>
                  <Td>
                    <Badge variant={batchVariant(b.status)}>{b.status}</Badge>
                  </Td>
                  <Td right mono>
                    {b.payouts}
                  </Td>
                  <Td right mono>
                    {formatMicros(b.totalMicros)}
                  </Td>
                  <Td right mono>
                    {prl(b.totalGrains)}
                  </Td>
                  <Td right mono>
                    {b.usdMicrosPerPrl ? formatMicros(b.usdMicrosPerPrl) : '—'}
                  </Td>
                  <Td right>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setSelected(b.id);
                      }}
                    >
                      {b.status === 'draft' ? 'Review' : 'Details'}
                    </Button>
                  </Td>
                </tr>
              ))}
            </DataTable>
            {data.batches.length === 0 && (
              <p className="mt-4 text-sm text-muted-foreground">No payout batches yet.</p>
            )}
            {shown && <BatchDetail key={shown} id={shown} payouts={data} />}
          </>
        )}
      </AdminGate>
    </>
  );
}
