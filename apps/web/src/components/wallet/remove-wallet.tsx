'use client';

import { useState } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { walletSession } from '@/lib/wallet/session';

export function RemoveWalletDialog({ trigger }: { trigger: 'link' | 'button' }) {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      onOpenChange={() => {
        setTyped('');
        setError(null);
      }}
    >
      <DialogTrigger asChild>
        {trigger === 'link' ? (
          <Button variant="link" className="h-auto p-0">
            Remove wallet from this browser
          </Button>
        ) : (
          <Button variant="destructive">Remove wallet from this browser</Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove this wallet?</DialogTitle>
          <DialogDescription>
            The encrypted wallet is deleted from this browser. Your PRL stays on the Pearl network,
            but you can only get it back with your recovery phrase. Without the phrase, it is lost
            for good.
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-2 text-sm">
          Type REMOVE to confirm
          <Input
            value={typed}
            autoComplete="off"
            onChange={(e) => {
              setTyped(e.target.value);
            }}
          />
        </label>
        {error && <FormAlert>{error}</FormAlert>}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button
            variant="destructive"
            disabled={typed !== 'REMOVE'}
            onClick={() => {
              walletSession.remove().catch(() => {
                setError('Could not remove the wallet. Try again.');
              });
            }}
          >
            Remove wallet
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
