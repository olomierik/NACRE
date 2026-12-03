'use client';

import type { PearlNetwork } from '@nacre/wallet-core';
import { Trash2Icon } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { Field, FormAlert } from '@/components/auth/form-bits';
import { CopyButton } from '@/components/copy-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { poisoningMatch, validateRecipient } from '@/lib/wallet/guards';
import type { WalletMeta } from '@/lib/wallet/storage';
import { AddressText } from './address-text';
import { useSaveWalletMeta } from './hooks';

export function AddressBook({ network, meta }: { network: PearlNetwork; meta: WalletMeta }) {
  const save = useSaveWalletMeta(network);
  const [label, setLabel] = useState('');
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);

  const check = address.trim() ? validateRecipient(address.trim(), network) : null;
  const lookalike = check?.ok
    ? poisoningMatch(
        check.address,
        [...meta.addressBook.map((e) => e.address), ...meta.recentRecipients],
        network,
      )
    : null;

  function onAdd(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!check?.ok) return;
    const name = label.trim();
    if (!name) {
      setError('Give the address a label.');
      return;
    }
    if (meta.addressBook.some((x) => x.address === check.address)) {
      setError('This address is already saved.');
      return;
    }
    setError(null);
    save.mutate(
      {
        ...meta,
        addressBook: [...meta.addressBook, { address: check.address, label: name.slice(0, 60) }],
      },
      {
        onSuccess: () => {
          setLabel('');
          setAddress('');
        },
      },
    );
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Saved addresses</CardTitle>
        </CardHeader>
        <CardContent>
          {meta.addressBook.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">
              Save addresses you pay often, so you don’t have to copy them from messages or history.
            </p>
          ) : (
            <ul className="divide-y divide-white/[0.06]">
              {meta.addressBook.map((e) => (
                <li key={e.address} className="flex items-start gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{e.label}</p>
                    <AddressText address={e.address} className="text-xs text-muted-foreground" />
                  </div>
                  <CopyButton value={e.address} iconOnly label={`Copy ${e.label}’s address`} />
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete ${e.label}`}
                    onClick={() => {
                      save.mutate({
                        ...meta,
                        addressBook: meta.addressBook.filter((x) => x.address !== e.address),
                      });
                    }}
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Add an address</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={onAdd} className="grid gap-4">
            <Field id="book-label" label="Label">
              <Input
                id="book-label"
                value={label}
                maxLength={60}
                autoComplete="off"
                onChange={(e) => {
                  setLabel(e.target.value);
                }}
              />
            </Field>
            <Field id="book-address" label="Pearl address">
              <Input
                id="book-address"
                value={address}
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => {
                  setAddress(e.target.value);
                }}
              />
            </Field>
            {check && !check.ok && <FormAlert>{check.message}</FormAlert>}
            {lookalike && (
              <FormAlert>
                This looks like an address you already use but differs in the middle. Check it
                carefully.
              </FormAlert>
            )}
            {check?.ok && <AddressText address={check.address} compare />}
            {error && <FormAlert>{error}</FormAlert>}
            <Button
              type="submit"
              className="justify-self-start"
              disabled={!check?.ok || save.isPending}
            >
              Save address
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
