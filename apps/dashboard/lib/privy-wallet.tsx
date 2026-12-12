'use client';

/**
 * Privy: sign in with an email or Google and get a wallet (https://docs.privy.io). Loaded only
 * when it is used, and only if NEXT_PUBLIC_PRIVY_APP_ID is set. Signing in to this site is
 * still our own SIWE check on the server; Privy only provides the wallet that signs.
 */
import {
  PrivyProvider,
  useLogin,
  usePrivy,
  useWallets,
  type PrivyClientConfig,
} from '@privy-io/react-auth';
import { useEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { arbitrum, base, mainnet, robinhood } from 'viem/chains';
import type { Eip1193 } from '@/components/live-trading';

/**
 * - login: ask who it is, even if someone is still signed in to Privy here;
 * - resume: finish a Google sign-in after Google sent the browser back to this page;
 * - use: the wallet signed in already, for a payment or a trade.
 */
export type PrivyMode = 'login' | 'resume' | 'use';

interface Request {
  mode: PrivyMode;
  /** Privy answered, so stop the "cannot connect" timer. */
  alive: () => void;
  resolve: (wallet: Eip1193) => void;
  reject: (e: unknown) => void;
}

/** viem's chains, typed for Privy: its optional fields do not allow an explicit undefined. */
type PrivyChain = NonNullable<PrivyClientConfig['defaultChain']>;

const CONFIG: PrivyClientConfig = {
  // Extension and phone wallets have their own buttons in the connect window.
  loginMethods: ['email', 'google'],
  appearance: { theme: 'dark', accentColor: '#22d3ee' },
  embeddedWallets: { ethereum: { createOnLogin: 'users-without-wallets' } },
  defaultChain: base as PrivyChain,
  supportedChains: [base, arbitrum, robinhood, mainnet] as PrivyChain[],
};

function Bridge({ request }: { request: Request }) {
  const { ready, authenticated, logout } = usePrivy();
  const { wallets } = useWallets();
  const { login } = useLogin({
    onError: (code) => {
      const reason: string = code;
      request.reject(
        reason === 'exited_auth_flow'
          ? Object.assign(new Error('You closed the Privy window.'), { code: 4001 })
          : new Error('Privy could not sign you in. Please try again.'),
      );
    },
  });
  const progress = useRef<{ of: Request; step: 'start' | 'leaving' | 'asked' | 'done' }>({
    of: request,
    step: 'start',
  });

  useEffect(() => {
    if (progress.current.of !== request) progress.current = { of: request, step: 'start' };
    const p = progress.current;
    if (!ready || p.step === 'done') return;
    if (request.mode !== 'resume' || authenticated) request.alive();

    if (p.step === 'start') {
      if (request.mode === 'resume' || (request.mode === 'use' && authenticated)) {
        p.step = 'asked';
      } else if (authenticated) {
        p.step = 'leaving';
        logout().catch(request.reject);
        return;
      }
    }
    if (p.step === 'start' || (p.step === 'leaving' && !authenticated)) {
      p.step = 'asked';
      login();
      return;
    }
    if (p.step !== 'asked' || !authenticated) return;
    // Privy makes the wallet right after the first sign-in, so it can arrive a moment later.
    const wallet = wallets.find((w) => w.walletClientType === 'privy');
    if (!wallet) return;
    p.step = 'done';
    wallet.getEthereumProvider().then(request.resolve, request.reject);
  }, [request, ready, authenticated, wallets, login, logout]);

  return null;
}

let root: Root | null = null;

/** One Privy per page, beside the app: its windows must outlive the one that asked. */
export function privyWallet(mode: PrivyMode): Promise<Eip1193> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error('Privy cannot connect right now. Please use another wallet.'));
    }, 30_000);
    const request: Request = {
      mode,
      alive: () => {
        window.clearTimeout(timer);
      },
      resolve,
      reject,
    };
    root ??= createRoot(document.body.appendChild(document.createElement('div')));
    root.render(
      <PrivyProvider appId={process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? ''} config={CONFIG}>
        <Bridge request={request} />
      </PrivyProvider>,
    );
  });
}
