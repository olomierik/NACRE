'use client';

import { WalletError, type PearlNetwork, type TxPlan } from '@nacre/wallet-core';
import {
  WrongPasswordError,
  planProtectCoins,
  quantumExposedUtxos,
  type WalletSnapshot,
} from '@nacre/wallet-app';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2Icon, Loader2Icon, ShieldCheckIcon, ShieldIcon } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { Field, FormAlert } from '@/components/auth/form-bits';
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
import { walletSession } from '@/lib/wallet/session';
import { useFeeEstimate } from './hooks';
import { Prl } from './overview';
import { formValue } from './form-value';

/**
 * Shown when coins sit on Taproot addresses (older Nacre addresses, or a phrase made in
 * Pearl's own wallet). Offers to move them, in one transaction, to this wallet's next P2MR
 * address, where the public key stays hidden until the coins are spent.
 */
export function ProtectCoins({
  network,
  snapshot,
}: {
  network: PearlNetwork;
  snapshot: WalletSnapshot;
}) {
  const fees = useFeeEstimate();
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sentTxid, setSentTxid] = useState<string | null>(null);

  const exposed = quantumExposedUtxos(snapshot);
  const exposedGrains = exposed.reduce((s, u) => s + u.valueGrains, 0n);

  if (sentTxid) {
    return (
      <Card>
        <CardContent className="flex items-start gap-3 pt-6 text-sm">
          <CheckCircle2Icon className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
          <p>
            Your coins are moving to quantum-resistant addresses. The balance updates once the
            network confirms it.
            <span className="mt-1 block font-mono text-xs break-all text-muted-foreground">
              {sentTxid}
            </span>
          </p>
        </CardContent>
      </Card>
    );
  }
  if (exposed.length === 0) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <ShieldCheckIcon className="size-4 text-success" aria-hidden />
        All your spendable coins are on quantum-resistant (P2MR) addresses.
      </p>
    );
  }

  function prepare() {
    setError(null);
    if (!fees.data) {
      setError('Fee rates are still loading. Try again in a moment.');
      return;
    }
    try {
      setPlan(planProtectCoins(snapshot, network, BigInt(fees.data.normal)));
    } catch (err) {
      setError(err instanceof WalletError ? err.message : 'Could not prepare the transfer.');
    }
  }

  return (
    <Card className="border-amber-400/30">
      <CardContent className="grid gap-3 pt-6 text-sm">
        <div className="flex items-start gap-3">
          <ShieldIcon className="mt-0.5 size-5 shrink-0 text-amber-300" aria-hidden />
          <div className="grid gap-1">
            <p className="font-medium">
              <Prl grains={exposedGrains} /> is on older addresses
            </p>
            <p className="text-muted-foreground">
              Those addresses show their public key, so a large quantum computer could one day take
              the coins. New payments already go to quantum-resistant addresses. Move these coins
              there too; it costs one network fee.
            </p>
          </div>
        </div>
        {error && <FormAlert>{error}</FormAlert>}
        <Button
          variant="outline"
          className="justify-self-start"
          disabled={fees.isLoading}
          onClick={prepare}
        >
          Move to quantum-resistant addresses
        </Button>
      </CardContent>
      {plan && (
        <ConfirmProtect
          plan={plan}
          onClose={() => {
            setPlan(null);
          }}
          onSent={(txid) => {
            setPlan(null);
            setSentTxid(txid);
          }}
        />
      )}
    </Card>
  );
}

function ConfirmProtect({
  plan,
  onClose,
  onSent,
}: {
  plan: TxPlan;
  onClose: () => void;
  onSent: (txid: string) => void;
}) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const moved = plan.outputs.reduce((s, o) => s + o.grains, 0n);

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
      await qc.invalidateQueries({ queryKey: ['wallet', 'snapshot'] });
      onSent(txid);
    })().catch((err: unknown) => {
      setBusy(false);
      setError(
        err instanceof WrongPasswordError
          ? 'Wrong password.'
          : err instanceof Error
            ? err.message
            : 'The transfer could not be sent.',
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
      <DialogContent className="max-w-lg">
        <form onSubmit={onSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Move coins to quantum-resistant addresses</DialogTitle>
            <DialogDescription>
              The coins stay in this wallet. They move to its next P2MR address, which keeps the
              public key hidden until you spend them.
            </DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">Coins</dt>
            <dd className="text-right">{plan.inputs.length}</dd>
            <dt className="text-muted-foreground">Network fee</dt>
            <dd className="text-right">
              <Prl grains={plan.feeGrains} />
            </dd>
            <dt className="font-medium">Arrives</dt>
            <dd className="text-right font-medium">
              <Prl grains={moved} />
            </dd>
          </dl>
          <p className="text-xs text-muted-foreground">
            Coins on P2MR addresses are found by Erica CFO Labs wallets on any device. Pearl’s own
            wallet does not show them yet.
          </p>
          <Field id="protect-password" label="Wallet password">
            <Input
              id="protect-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </Field>
          {error && <FormAlert>{error}</FormAlert>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="nacre" disabled={busy}>
              {busy && <Loader2Icon className="animate-spin" />}
              {busy ? 'Signing and sending…' : 'Move coins'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
