'use client';

import { Loader2Icon, LockKeyholeIcon } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { Field, FormAlert } from '@/components/auth/form-bits';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { walletSession } from '@/lib/wallet/session';
import { formValue } from './form-value';
import { WrongPasswordError } from '@/lib/wallet/vault';
import { RemoveWalletDialog } from './remove-wallet';

export function UnlockWallet() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const password = formValue(new FormData(formEl), 'password');
    setBusy(true);
    setError(null);
    walletSession
      .unlock(password)
      .then(() => {
        formEl.reset();
      })
      .catch((err: unknown) => {
        setError(
          err instanceof WrongPasswordError ? 'Wrong password.' : 'Could not open the wallet.',
        );
        setBusy(false);
      });
  }

  return (
    <Card className="mx-auto max-w-md">
      <CardContent className="pt-6">
        <form onSubmit={onSubmit} className="grid gap-4">
          <p className="flex items-center gap-2 font-medium">
            <LockKeyholeIcon className="size-4" aria-hidden /> Wallet locked
          </p>
          <Field id="unlock-password" label="Wallet password">
            <Input
              id="unlock-password"
              name="password"
              type="password"
              autoComplete="current-password"
              autoFocus
              required
            />
          </Field>
          {error && <FormAlert>{error}</FormAlert>}
          <Button type="submit" variant="nacre" disabled={busy}>
            {busy && <Loader2Icon className="animate-spin" />}
            {busy ? 'Unlocking…' : 'Unlock'}
          </Button>
        </form>
        <div className="mt-6 border-t border-white/[0.06] pt-4 text-sm text-muted-foreground">
          Forgot the password? Remove the wallet from this browser and import your recovery phrase
          again. <RemoveWalletDialog trigger="link" />
        </div>
      </CardContent>
    </Card>
  );
}
