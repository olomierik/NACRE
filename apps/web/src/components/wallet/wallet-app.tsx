'use client';

import { NETWORKS, type PearlNetwork } from '@nacre/wallet-core';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2Icon, LockIcon } from 'lucide-react';
import { useEffect } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { walletSession } from '@/lib/wallet/session';
import { AddressBook } from './address-book';
import { useChainTip, useWalletMeta, useWalletSnapshot, useWalletStatus } from './hooks';
import { NetworkBanner } from './network-banner';
import { Onboarding } from './onboarding';
import { Overview } from './overview';
import { ProtectCoins } from './protect-coins';
import { Receive } from './receive';
import { Send } from './send';
import { UnlockWallet } from './unlock';
import { WalletSettings } from './wallet-settings';

const ACTIVITY = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

function Spinner() {
  return (
    <div className="flex justify-center py-16 text-muted-foreground">
      <Loader2Icon className="size-5 animate-spin" aria-label="Loading" />
    </div>
  );
}

function UnlockedWallet({ network }: { network: PearlNetwork }) {
  const snapshot = useWalletSnapshot(network);
  const meta = useWalletMeta(network);
  const tip = useChainTip();

  if (snapshot.isError) {
    return (
      <FormAlert>
        Couldn’t load your balance: {snapshot.error.message}{' '}
        <button type="button" className="underline" onClick={() => void snapshot.refetch()}>
          Try again
        </button>
      </FormAlert>
    );
  }
  if (!snapshot.data || !meta.data) return <Spinner />;

  return (
    <Tabs defaultValue="overview">
      <TabsList className="mb-6">
        <TabsTrigger value="overview">Overview</TabsTrigger>
        <TabsTrigger value="send">Send</TabsTrigger>
        <TabsTrigger value="receive">Receive</TabsTrigger>
        <TabsTrigger value="book">Address book</TabsTrigger>
        <TabsTrigger value="settings">Settings</TabsTrigger>
      </TabsList>
      <TabsContent value="overview" className="grid gap-6">
        <ProtectCoins network={network} snapshot={snapshot.data} />
        <Overview
          snapshot={snapshot.data}
          tip={tip.data}
          refreshing={snapshot.isFetching}
          onRefresh={() => void snapshot.refetch()}
        />
      </TabsContent>
      <TabsContent value="send">
        <Send network={network} snapshot={snapshot.data} meta={meta.data} />
      </TabsContent>
      <TabsContent value="receive">
        <Receive
          address={snapshot.data.nextReceive}
          taprootAddress={snapshot.data.nextTaprootReceive}
        />
      </TabsContent>
      <TabsContent value="book">
        <AddressBook network={network} meta={meta.data} />
      </TabsContent>
      <TabsContent value="settings">
        <WalletSettings network={network} meta={meta.data} />
      </TabsContent>
    </Tabs>
  );
}

/**
 * The non-custodial wallet. Keys live only in `walletSession` (module memory); this
 * component reads its status. Leaving the page, or 5 idle minutes, locks the wallet.
 */
export function WalletApp() {
  const status = useWalletStatus();
  const tip = useChainTip();
  const qc = useQueryClient();

  useEffect(() => {
    void walletSession.load();
    return () => {
      walletSession.lock();
      qc.removeQueries({ queryKey: ['wallet', 'snapshot'] });
    };
  }, [qc]);

  useEffect(() => {
    if (status.state !== 'unlocked') {
      qc.removeQueries({ queryKey: ['wallet', 'snapshot'] });
      return;
    }
    const touch = () => {
      walletSession.touch();
    };
    for (const e of ACTIVITY) window.addEventListener(e, touch, { passive: true });
    return () => {
      for (const e of ACTIVITY) window.removeEventListener(e, touch);
    };
  }, [status.state, qc]);

  const served = tip.data?.network;
  const serverNetwork =
    served !== undefined && Object.hasOwn(NETWORKS, served) ? (served as PearlNetwork) : null;
  const walletNetwork =
    status.state === 'locked' || status.state === 'unlocked' ? status.network : null;
  const network = walletNetwork ?? serverNetwork;
  const mismatch =
    walletNetwork !== null && serverNetwork !== null && walletNetwork !== serverNetwork;

  let body;
  if (status.state === 'loading') body = <Spinner />;
  else if (status.state === 'locked') body = <UnlockWallet />;
  else if (status.state === 'unlocked') {
    body = mismatch ? null : <UnlockedWallet network={status.network} />;
  } else if (serverNetwork) body = <Onboarding network={serverNetwork} />;
  else if (tip.isError)
    body = <FormAlert>The wallet service is unavailable right now: {tip.error.message}</FormAlert>;
  else body = <Spinner />;

  return (
    <>
      <PageHeader
        title="Wallet"
        description="Non-custodial Pearl (PRL) wallet. Your recovery phrase and keys never leave this browser."
        action={
          status.state === 'unlocked' ? (
            <Button
              variant="outline"
              onClick={() => {
                walletSession.lock();
              }}
            >
              <LockIcon /> Lock
            </Button>
          ) : undefined
        }
      />
      {network && <NetworkBanner network={network} />}
      {mismatch && (
        <div className="mb-6">
          <FormAlert>
            This wallet was made for {walletNetwork}, but Erica CFO Labs’ node runs {serverNetwork}.
            Balances and payments are unavailable here.
          </FormAlert>
        </div>
      )}
      {body}
    </>
  );
}
