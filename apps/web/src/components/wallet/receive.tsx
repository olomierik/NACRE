'use client';

import type { DerivedAddress } from '@nacre/wallet-core';
import { ShieldCheckIcon, TriangleAlertIcon } from 'lucide-react';
import { useState } from 'react';
import { CopyButton } from '@/components/copy-button';
import { Card, CardContent } from '@/components/ui/card';
import { NOT_NATIVE_PEARL_WARNING } from '@nacre/wallet-app';
import { AddressText } from './address-text';
import { QrCode } from './qr-code';

/**
 * Shows the next P2MR (quantum-resistant) receive address. A Taproot address is one click
 * away for senders whose software can't pay `prl1z…` addresses yet.
 */
export function Receive({
  address,
  taprootAddress,
}: {
  address: DerivedAddress;
  taprootAddress: DerivedAddress;
}) {
  const [legacy, setLegacy] = useState(false);
  const shown = legacy ? taprootAddress : address;
  return (
    <Card>
      <CardContent className="grid gap-6 pt-6 md:grid-cols-[auto_1fr]">
        <QrCode value={shown.address} label="QR code of your receive address" />
        <div className="grid content-start gap-4">
          <div>
            <p className="text-sm font-medium">Your Pearl address</p>
            <p className="mt-0.5 text-xs font-medium text-amber-300">
              Pearl (PRL) native network only
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
            <AddressText address={shown.address} />
          </div>
          <CopyButton value={shown.address} label="Copy address" className="justify-self-start" />
          {legacy ? (
            <div className="flex gap-2.5 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3 text-sm text-amber-100">
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>
                This older-style (Taproot) address shows its public key, so it is not
                quantum-resistant. Use it only if the sender can’t pay a prl1z… address, then move
                the coins with “Move to quantum-resistant addresses” on the Overview tab.
              </p>
            </div>
          ) : (
            <p className="flex items-start gap-2 text-xs text-muted-foreground">
              <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
              Quantum-resistant (P2MR) address: its public key stays hidden until you spend the
              coins. A fresh address is shown after this one receives a payment; older addresses
              keep working.
            </p>
          )}
          <button
            type="button"
            className="justify-self-start text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            onClick={() => {
              setLegacy((v) => !v);
            }}
          >
            {legacy
              ? 'Show my quantum-resistant address'
              : 'The sender can’t pay this address? Show an older-style address'}
          </button>
          <div className="flex gap-2.5 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3 text-sm text-amber-100">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>{NOT_NATIVE_PEARL_WARNING}</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
