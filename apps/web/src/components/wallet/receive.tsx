'use client';

import type { DerivedAddress } from '@nacre/wallet-core';
import { TriangleAlertIcon } from 'lucide-react';
import { CopyButton } from '@/components/copy-button';
import { Card, CardContent } from '@/components/ui/card';
import { NOT_NATIVE_PEARL_WARNING } from '@/lib/wallet/guards';
import { AddressText } from './address-text';
import { QrCode } from './qr-code';

export function Receive({ address }: { address: DerivedAddress }) {
  return (
    <Card>
      <CardContent className="grid gap-6 pt-6 md:grid-cols-[auto_1fr]">
        <QrCode value={address.address} label="QR code of your receive address" />
        <div className="grid content-start gap-4">
          <div>
            <p className="text-sm font-medium">Your Pearl address</p>
            <p className="mt-0.5 text-xs font-medium text-amber-300">
              Pearl (PRL) native network only
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
            <AddressText address={address.address} />
          </div>
          <CopyButton value={address.address} label="Copy address" className="justify-self-start" />
          <p className="text-xs text-muted-foreground">
            A fresh address is shown after this one receives a payment. Older addresses keep
            working.
          </p>
          <div className="flex gap-2.5 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3 text-sm text-amber-100">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>{NOT_NATIVE_PEARL_WARNING}</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
