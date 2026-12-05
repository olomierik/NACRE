'use client';

import { Loader2Icon } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { CopyButton } from '@/components/copy-button';
import { Field, FormAlert } from '@/components/auth/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useFeeQuote, useListingFee, useSubmitFeePayment } from '@/lib/miner';

const timeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const fmt = (iso: string | null) => (iso ? timeFmt.format(new Date(iso)) : '—');

/** Robinhood Chain block explorer (https://docs.robinhood.com/chain/connecting). */
function explorerTx(chainId: number, hash: string): string {
  const base =
    chainId === 46630
      ? 'https://explorer.testnet.chain.robinhood.com'
      : 'https://robinhoodchain.blockscout.com';
  return `${base}/tx/${hash}`;
}

const STATUS: Record<
  'pending' | 'confirmed' | 'rejected',
  { label: string; variant: 'soon' | 'live' | 'destructive' }
> = {
  pending: { label: 'Settling', variant: 'soon' },
  confirmed: { label: 'Paid', variant: 'live' },
  rejected: { label: 'Rejected', variant: 'destructive' },
};

/**
 * Monthly listing fee (M19): 5 USD in ETH on Robinhood Chain, sent from the owner's own
 * wallet to Nacre's public fee address. Shown only while the fee is on.
 */
export function FeePanel({ endpointId }: { endpointId: string }) {
  const fee = useListingFee(endpointId, true);
  const getQuote = useFeeQuote();
  const submit = useSubmitFeePayment();
  const [txHash, setTxHash] = useState('');

  if (fee.isPending) {
    return <Loader2Icon className="mt-3 size-4 animate-spin" aria-label="Loading listing fee" />;
  }
  if (fee.error) return <FormAlert>{fee.error.message}</FormAlert>;
  const s = fee.data;
  if (!s.enabled) return null;

  const paid = s.paidThrough !== null && new Date(s.paidThrough) > new Date();
  const quote = s.openQuote;
  const pending = s.payments.find((p) => p.status === 'pending');

  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (!quote) return;
    submit.mutate(
      { quoteId: quote.id, txHash: txHash.trim() },
      {
        onSuccess: () => {
          setTxHash('');
        },
      },
    );
  }

  return (
    <div className="mt-4 grid gap-3 border-t border-white/[0.06] pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium">Listing fee</p>
        {paid ? (
          <Badge variant="live">Paid until {fmt(s.paidThrough)}</Badge>
        ) : (
          <Badge variant="soon">Not paid · no traffic</Badge>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        ${s.feeUsd} every {s.periodDays} days, paid in ETH on Robinhood Chain from your own wallet.
        If you delist early, the unused days are refunded to the address you paid from.
      </p>

      {pending && (
        <FormAlert kind="success">
          Payment found. It settles about 20 minutes after it was included, once it is final on
          Ethereum; this page updates by itself.
        </FormAlert>
      )}

      {!quote && !pending && (
        <div>
          <Button
            size="sm"
            variant={paid ? 'outline' : 'default'}
            disabled={getQuote.isPending}
            onClick={() => {
              getQuote.mutate(endpointId);
            }}
          >
            {getQuote.isPending && <Loader2Icon className="animate-spin" />}
            {paid ? 'Pay the next period early' : 'Pay the listing fee'}
          </Button>
          {getQuote.error && (
            <div className="mt-2">
              <FormAlert>{getQuote.error.message}</FormAlert>
            </div>
          )}
        </div>
      )}

      {quote && (
        <div className="grid gap-3 rounded-lg border border-white/[0.08] p-3">
          <p className="text-sm">
            Send <span className="font-mono font-medium">{quote.eth} ETH</span> or more ($
            {quote.feeUsd} at ${quote.usdPerEth}/ETH) on{' '}
            <span className="font-medium">Robinhood Chain</span> (chain ID{' '}
            <span className="font-mono">{quote.chainId}</span>) before {fmt(quote.expiresAt)}.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="rounded bg-white/[0.04] px-2 py-1 font-mono text-xs break-all">
              {quote.payTo}
            </code>
            <CopyButton value={quote.payTo} label="Copy address" />
            <CopyButton value={quote.eth} label="Copy amount" />
          </div>
          <p className="text-xs text-warning">
            Send ETH on Robinhood Chain only, not Ethereum or another network, and from a wallet you
            control: refunds go back to the sending address.
          </p>
          <form onSubmit={onSubmit} className="grid gap-2 sm:max-w-xl">
            <Field id={`fee-tx-${endpointId}`} label="Transaction hash">
              <Input
                id={`fee-tx-${endpointId}`}
                className="font-mono"
                placeholder="0x…"
                value={txHash}
                onChange={(e) => {
                  setTxHash(e.target.value);
                }}
                required
              />
            </Field>
            {submit.error && <FormAlert>{submit.error.message}</FormAlert>}
            <div>
              <Button type="submit" size="sm" disabled={submit.isPending}>
                {submit.isPending && <Loader2Icon className="animate-spin" />} I&apos;ve paid
              </Button>
            </div>
          </form>
        </div>
      )}

      {s.payments.length > 0 && (
        <ul className="grid gap-1.5 text-sm" aria-label="Listing fee payments">
          {s.payments.map((p) => (
            <li key={p.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span className="w-36 shrink-0 text-xs text-muted-foreground">
                {fmt(p.createdAt)}
              </span>
              <Badge variant={STATUS[p.status].variant}>{STATUS[p.status].label}</Badge>
              <a
                href={explorerTx(s.chainId, p.txHash)}
                target="_blank"
                rel="noreferrer noopener"
                className="font-mono text-xs text-muted-foreground underline-offset-2 hover:underline"
              >
                {p.txHash.slice(0, 10)}…{p.txHash.slice(-6)}
              </a>
              {p.eth && <span className="font-mono text-xs">{p.eth} ETH</span>}
              {p.periodEnd && (
                <span className="text-xs text-muted-foreground">
                  {fmt(p.periodStart)} → {fmt(p.periodEnd)}
                </span>
              )}
              {p.rejectReason && <span className="text-xs text-destructive">{p.rejectReason}</span>}
              {p.refund && (
                <span className="text-xs text-muted-foreground">
                  Refund {p.refund.eth} ETH · {p.refund.status === 'sent' ? 'sent' : 'on its way'}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
