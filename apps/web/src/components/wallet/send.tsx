'use client';

import {
  WalletError,
  formatPrl,
  parsePrl,
  planSweep,
  planTransaction,
  type PearlNetwork,
  type TxPlan,
  type Utxo,
} from '@nacre/wallet-core';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2Icon, Loader2Icon, ShieldAlertIcon, TriangleAlertIcon } from 'lucide-react';
import { useMemo, useState, type SubmitEvent } from 'react';
import { Field, FormAlert } from '@/components/auth/form-bits';
import { CopyButton } from '@/components/copy-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { walletFetch } from '@/lib/wallet/chain';
import {
  foreignTokenWarning,
  isFeeHigh,
  isLargeSend,
  poisoningMatch,
  validateRecipient,
} from '@/lib/wallet/guards';
import type { WalletSnapshot } from '@/lib/wallet/scan';
import { walletSession } from '@/lib/wallet/session';
import { formValue } from './form-value';
import type { WalletMeta } from '@/lib/wallet/storage';
import { WrongPasswordError } from '@/lib/wallet/vault';
import { cn } from '@/lib/utils';
import { AddressText } from './address-text';
import { useFeeEstimate, useSaveWalletMeta } from './hooks';
import { Prl } from './overview';

type FeeLevel = 'slow' | 'normal' | 'fast';
const FEE_LEVELS: { level: FeeLevel; label: string; hint: string }[] = [
  { level: 'slow', label: 'Slow', hint: '≈ 24 blocks' },
  { level: 'normal', label: 'Normal', hint: '≈ 6 blocks' },
  { level: 'fast', label: 'Fast', hint: '≈ 2 blocks' },
];

function Warning({ tone, children }: { tone: 'red' | 'amber'; children: React.ReactNode }) {
  return (
    <div
      role="alert"
      className={cn(
        'flex gap-2.5 rounded-lg border p-3 text-sm',
        tone === 'red'
          ? 'border-destructive/40 bg-destructive/15 text-red-200'
          : 'border-amber-400/30 bg-amber-400/10 text-amber-100',
      )}
    >
      {tone === 'red' ? (
        <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
      ) : (
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
      )}
      <div>{children}</div>
    </div>
  );
}

function ReviewDialog({
  plan,
  to,
  label,
  spendable,
  limit,
  network,
  onClose,
  onSent,
}: {
  plan: TxPlan;
  to: string;
  label: string | undefined;
  spendable: bigint;
  limit: bigint | null;
  network: PearlNetwork;
  onClose: () => void;
  onSent: (txid: string) => void;
}) {
  const large = isLargeSend(plan.sendGrains, spendable, limit);
  const feeHigh = isFeeHigh(plan.feeGrains, plan.sendGrains);
  const [largeOk, setLargeOk] = useState(false);
  const [feeOk, setFeeOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const total = plan.sendGrains + plan.feeGrains;

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const password = formValue(new FormData(formEl), 'password');
    formEl.reset();
    setBusy(true);
    setError(null);
    (async () => {
      await walletSession.confirmPassword(password);
      const signed = walletSession.sign(plan);
      const { txid } = await walletFetch<{ txid: string }>('/wallet/broadcast', {
        rawTxHex: signed.hex,
      });
      onSent(txid);
    })().catch((err: unknown) => {
      setBusy(false);
      setError(
        err instanceof WrongPasswordError
          ? 'Wrong password.'
          : err instanceof Error
            ? err.message
            : 'The payment could not be sent.',
      );
    });
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !busy) onClose();
      }}
    >
      <DialogContent className="max-w-xl">
        <form onSubmit={onSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Review payment</DialogTitle>
            <DialogDescription>
              Check the whole address against the one you were given, especially the highlighted
              middle.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
            <p className="mb-1 text-xs text-muted-foreground">To{label ? ` · ${label}` : ''}</p>
            <AddressText address={to} compare />
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">Amount</dt>
            <dd className="text-right">
              <Prl grains={plan.sendGrains} />
            </dd>
            <dt className="text-muted-foreground">Network fee</dt>
            <dd className="text-right">
              <Prl grains={plan.feeGrains} />
              <span className="block text-xs text-muted-foreground">
                {plan.feeRate.toString()} grains/vB × {plan.vsize} vB
              </span>
            </dd>
            <dt className="font-medium">Total</dt>
            <dd className="text-right font-medium">
              <Prl grains={total} />
            </dd>
            <dt className="text-muted-foreground">Network</dt>
            <dd className="text-right">{network}</dd>
          </dl>

          {large && (
            <label className="flex items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3 text-sm text-amber-100">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={largeOk}
                onChange={(e) => {
                  setLargeOk(e.target.checked);
                }}
              />
              This is a large payment (
              {limit !== null && plan.sendGrains > limit
                ? 'above your limit'
                : 'more than a quarter of your balance'}
              ). I have checked the address and amount.
            </label>
          )}
          {feeHigh && (
            <label className="flex items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3 text-sm text-amber-100">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={feeOk}
                onChange={(e) => {
                  setFeeOk(e.target.checked);
                }}
              />
              The fee is more than 10% of the amount. I want to pay {formatPrl(plan.feeGrains)} PRL
              in fees anyway.
            </label>
          )}

          <Field id="send-password" label="Wallet password">
            <Input
              id="send-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </Field>
          {error && <FormAlert>{error}</FormAlert>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              Back
            </Button>
            <Button
              type="submit"
              variant="nacre"
              disabled={busy || (large && !largeOk) || (feeHigh && !feeOk)}
            >
              {busy && <Loader2Icon className="animate-spin" />}
              {busy ? 'Signing and sending…' : `Send ${formatPrl(plan.sendGrains)} PRL`}
            </Button>
          </DialogFooter>
          <p className="text-xs text-muted-foreground">
            The transaction is signed in this browser. Only the signed transaction is sent to the
            network.
          </p>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Send({
  network,
  snapshot,
  meta,
}: {
  network: PearlNetwork;
  snapshot: WalletSnapshot;
  meta: WalletMeta;
}) {
  const qc = useQueryClient();
  const fees = useFeeEstimate();
  const saveMeta = useSaveWalletMeta(network);
  const [to, setTo] = useState('');
  const [pasted, setPasted] = useState(false);
  const [amount, setAmount] = useState('');
  const [max, setMax] = useState(false);
  const [level, setLevel] = useState<FeeLevel>('normal');
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  const target = to.trim();
  const check = target ? validateRecipient(target, network) : null;
  const own = useMemo(() => snapshot.addresses.map((a) => a.address), [snapshot.addresses]);
  const known = [...meta.addressBook.map((e) => e.address), ...meta.recentRecipients, ...own];
  const poison = check?.ok ? poisoningMatch(check.address, known, network) : null;
  const foreign = check ? foreignTokenWarning(check) : null;
  const saved = check?.ok ? meta.addressBook.find((e) => e.address === check.address) : undefined;
  const toSelf = check?.ok === true && own.includes(check.address);

  let amountGrains: bigint | null = null;
  let amountError: string | null = null;
  if (!max && amount.trim()) {
    try {
      amountGrains = parsePrl(amount.trim());
      if (amountGrains === 0n) amountError = 'Enter an amount above zero.';
    } catch (e) {
      amountError = e instanceof WalletError ? e.message : 'Invalid amount.';
    }
  }

  const utxos: Utxo[] = snapshot.utxos
    .filter((u) => u.spendable)
    .map((u) => ({
      txid: u.txid,
      vout: u.vout,
      valueGrains: BigInt(u.valueGrains),
      scriptHex: u.scriptHex,
      chain: u.chain,
      index: u.index,
      spendable: true,
    }));
  const feeRate = fees.data ? BigInt(fees.data[level]) : null;
  const limit = meta.largeSendLimitGrains === null ? null : BigInt(meta.largeSendLimitGrains);
  const ready =
    check?.ok === true &&
    feeRate !== null &&
    (max || (amountGrains !== null && amountError === null));

  function onReview(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!check?.ok || feeRate === null) return;
    try {
      setPlanError(null);
      setPlan(
        max
          ? planSweep({ network, utxos, to: check.address, feeRate })
          : planTransaction({
              network,
              utxos,
              recipients: [{ address: check.address, grains: amountGrains ?? 0n }],
              feeRate,
              change: snapshot.nextChange,
            }),
      );
    } catch (err) {
      setPlanError(err instanceof WalletError ? err.message : 'Could not prepare this payment.');
    }
  }

  if (sent) {
    return (
      <Card>
        <CardContent className="grid gap-4 pt-6">
          <p className="flex items-center gap-2 font-medium text-success">
            <CheckCircle2Icon className="size-5" aria-hidden /> Payment sent to the network
          </p>
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            Transaction ID{' '}
            <span className="font-mono text-xs break-all text-foreground">{sent}</span>
            <CopyButton value={sent} iconOnly label="Copy transaction ID" />
          </p>
          <p className="text-sm text-muted-foreground">
            It shows as pending in History until it is mined.
          </p>
          <Button
            className="justify-self-start"
            variant="outline"
            onClick={() => {
              setSent(null);
              setTo('');
              setAmount('');
              setMax(false);
              setPasted(false);
            }}
          >
            New payment
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="pt-6">
        <form onSubmit={onReview} className="grid gap-5">
          <Field id="send-to" label="Recipient address">
            <Input
              id="send-to"
              value={to}
              placeholder={`${network === 'mainnet' ? 'prl1p' : network === 'regtest' ? 'rprl1p' : 'tprl1p'}…`}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="font-mono"
              aria-invalid={check !== null && !check.ok}
              onPaste={() => {
                setPasted(true);
              }}
              onChange={(e) => {
                setTo(e.target.value);
                setPlanError(null);
              }}
            />
          </Field>
          {meta.addressBook.length > 0 && (
            <div className="-mt-3 flex flex-wrap gap-1.5">
              {meta.addressBook.map((e) => (
                <Button
                  key={e.address}
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setTo(e.address);
                    setPasted(false);
                  }}
                >
                  {e.label}
                </Button>
              ))}
            </div>
          )}
          {check && !check.ok && <FormAlert>{check.message}</FormAlert>}
          {foreign && <Warning tone="amber">{foreign}</Warning>}
          {poison && (
            <Warning tone="red">
              <p className="font-medium">Possible address poisoning</p>
              <p className="mt-1">
                This address starts and ends like one you’ve used before, but the middle is
                different. Scammers send tiny payments from look-alike addresses so you copy theirs
                by mistake.
              </p>
              <p className="mt-2 text-xs">Known address:</p>
              <AddressText address={poison} compare />
            </Warning>
          )}
          {check?.ok && pasted && !poison && (
            <div className="-mt-2 rounded-lg border border-white/10 bg-white/[0.03] p-3">
              <p className="mb-1 text-xs text-muted-foreground">
                Pasted address. Compare it in full with the original: malware can swap clipboard
                contents.
              </p>
              <AddressText address={check.address} compare />
            </div>
          )}
          {saved && <p className="-mt-3 text-xs text-success">Saved address: {saved.label}</p>}
          {toSelf && (
            <p className="-mt-3 text-xs text-muted-foreground">
              This is one of your own addresses.
            </p>
          )}

          <Field
            id="send-amount"
            label="Amount (PRL)"
            hint={
              <button
                type="button"
                className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                onClick={() => {
                  setMax((m) => !m);
                }}
              >
                {max ? 'Enter an amount' : 'Send everything'}
              </button>
            }
          >
            <Input
              id="send-amount"
              inputMode="decimal"
              autoComplete="off"
              className="font-mono"
              disabled={max}
              value={max ? 'All spendable PRL (minus the fee)' : amount}
              aria-invalid={amountError !== null}
              onChange={(e) => {
                setAmount(e.target.value);
                setPlanError(null);
              }}
            />
          </Field>
          <p className="-mt-3 text-xs text-muted-foreground">
            Spendable: <Prl grains={snapshot.spendableGrains} /> · No USD estimate yet (no PRL price
            source).
          </p>
          {amountError && <FormAlert>{amountError}</FormAlert>}

          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium">Network fee</legend>
            {fees.isError && (
              <FormAlert>Fee estimates are unavailable. Try again shortly.</FormAlert>
            )}
            <div className="grid grid-cols-3 gap-2">
              {FEE_LEVELS.map((f) => (
                <label
                  key={f.level}
                  className={cn(
                    'cursor-pointer rounded-lg border p-3 text-sm transition',
                    level === f.level
                      ? 'border-white/30 bg-white/[0.06]'
                      : 'border-white/10 hover:bg-white/[0.03]',
                  )}
                >
                  <input
                    type="radio"
                    name="fee"
                    className="sr-only"
                    checked={level === f.level}
                    onChange={() => {
                      setLevel(f.level);
                    }}
                  />
                  <span className="block font-medium">{f.label}</span>
                  <span className="block text-xs text-muted-foreground">
                    {fees.data ? `${fees.data[f.level]} grains/vB` : '…'} · {f.hint}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {planError && <FormAlert>{planError}</FormAlert>}
          <Button type="submit" variant="nacre" disabled={!ready}>
            Review payment
          </Button>
        </form>
      </CardContent>
      {plan && check?.ok && (
        <ReviewDialog
          plan={plan}
          to={check.address}
          label={saved?.label}
          spendable={snapshot.spendableGrains}
          limit={limit}
          network={network}
          onClose={() => {
            setPlan(null);
          }}
          onSent={(txid) => {
            const recent = [
              check.address,
              ...meta.recentRecipients.filter((a) => a !== check.address),
            ];
            saveMeta.mutate({ ...meta, recentRecipients: recent.slice(0, 50) });
            void qc.invalidateQueries({ queryKey: ['wallet', 'snapshot'] });
            setPlan(null);
            setSent(txid);
          }}
        />
      )}
    </Card>
  );
}
