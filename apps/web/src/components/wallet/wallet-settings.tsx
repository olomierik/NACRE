'use client';

import { WalletError, formatPrl, parsePrl, type PearlNetwork } from '@nacre/wallet-core';
import { LockIcon } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { Field, FormAlert } from '@/components/auth/form-bits';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { walletSession } from '@/lib/wallet/session';
import type { WalletMeta } from '@/lib/wallet/storage';
import { useSaveWalletMeta } from './hooks';
import { RemoveWalletDialog } from './remove-wallet';

export function WalletSettings({ network, meta }: { network: PearlNetwork; meta: WalletMeta }) {
  const save = useSaveWalletMeta(network);
  const [limit, setLimit] = useState(
    meta.largeSendLimitGrains === null ? '' : formatPrl(BigInt(meta.largeSendLimitGrains)),
  );
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function onSave(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaved(false);
    let grains: string | null = null;
    if (limit.trim()) {
      try {
        grains = parsePrl(limit.trim()).toString();
      } catch (err) {
        setError(err instanceof WalletError ? err.message : 'Invalid amount.');
        return;
      }
    }
    setError(null);
    save.mutate(
      { ...meta, largeSendLimitGrains: grains },
      {
        onSuccess: () => {
          setSaved(true);
        },
      },
    );
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Security</CardTitle>
          <CardDescription>
            The wallet locks after 5 minutes without activity, and when you leave this page. Sending
            always asks for the password again.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            variant="outline"
            onClick={() => {
              walletSession.lock();
            }}
          >
            <LockIcon /> Lock now
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Large-payment limit</CardTitle>
          <CardDescription>
            Payments above this amount (or above a quarter of your balance) need an extra
            confirmation.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSave} className="grid max-w-sm gap-4">
            <Field id="limit" label="Limit in PRL (empty for none)">
              <Input
                id="limit"
                inputMode="decimal"
                className="font-mono"
                value={limit}
                onChange={(e) => {
                  setLimit(e.target.value);
                  setSaved(false);
                }}
              />
            </Field>
            {error && <FormAlert>{error}</FormAlert>}
            {saved && <FormAlert kind="success">Saved.</FormAlert>}
            <Button type="submit" className="justify-self-start" disabled={save.isPending}>
              Save limit
            </Button>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Remove from this browser</CardTitle>
          <CardDescription>
            Network: {network}. Make sure you have your recovery phrase before removing the wallet.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <RemoveWalletDialog trigger="button" />
        </CardContent>
      </Card>
    </div>
  );
}
