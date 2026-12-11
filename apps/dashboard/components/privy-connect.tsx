'use client';

/**
 * Privy: email / Google sign-up that creates an embedded wallet for the user, plus mobile
 * wallets over WalletConnect (QR). Loaded only when NEXT_PUBLIC_PRIVY_APP_ID is set.
 * Whatever wallet Privy returns, sign-in is still our own SIWE check on the server.
 */
import { PrivyProvider, usePrivy, useWallets } from '@privy-io/react-auth';
import { Mail } from 'lucide-react';
import { useEffect, useRef } from 'react';

export interface Eip1193Like {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

function Inner({
  disabled,
  onWallet,
}: {
  disabled: boolean;
  onWallet: (provider: Eip1193Like, address: string) => void;
}) {
  const { ready, authenticated, login } = usePrivy();
  const { wallets } = useWallets();
  const asked = useRef(false);
  const handed = useRef(false);

  useEffect(() => {
    if (!asked.current || handed.current || !authenticated) return;
    const w = wallets.find((x) => x.walletClientType === 'privy') ?? wallets[0];
    if (!w) return;
    handed.current = true;
    void w.getEthereumProvider().then((p) => {
      onWallet(p as Eip1193Like, w.address);
    });
  }, [authenticated, wallets, onWallet]);

  return (
    <button
      type="button"
      disabled={!ready || disabled}
      onClick={() => {
        asked.current = true;
        handed.current = false;
        login();
      }}
      className="flex w-full items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-left text-sm transition-colors hover:border-[#22d3ee] disabled:opacity-60"
    >
      <Mail className="size-7 p-1 text-[#a78bfa]" aria-hidden />
      <span className="flex-1">
        <span className="block font-medium">Email, Google or mobile wallet</span>
        <span className="block text-xs text-[#8a93b2]">
          Creates a wallet for you, or scan with WalletConnect
        </span>
      </span>
    </button>
  );
}

export default function PrivyConnect(props: {
  disabled: boolean;
  onWallet: (provider: Eip1193Like, address: string) => void;
}) {
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? '';
  const wc = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ['email', 'google', 'wallet'],
        appearance: { theme: 'dark', accentColor: '#22d3ee', showWalletLoginFirst: false },
        embeddedWallets: { ethereum: { createOnLogin: 'users-without-wallets' } },
        ...(wc ? { walletConnectCloudProjectId: wc } : {}),
      }}
    >
      <Inner {...props} />
    </PrivyProvider>
  );
}
