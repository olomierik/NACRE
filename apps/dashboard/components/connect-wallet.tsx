'use client';

/**
 * "Connect wallet": finds browser wallets through EIP-6963 (each wallet announces its own
 * name and icon, https://eips.ethereum.org/EIPS/eip-6963), asks for the account, then signs
 * a Sign-In with Ethereum message. Signing is free and grants no access to funds.
 */
import { Loader2, Wallet, X } from 'lucide-react';
import { useEffect, useState, useTransition } from 'react';
import { toHex } from 'viem';
import { createSiweMessage } from 'viem/siwe';
import { getSignInNonce, signInWithWallet } from '@/actions/wallet';

interface Eip1193 {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}
interface WalletInfo {
  uuid: string;
  name: string;
  icon: string;
  rdns: string;
}
interface Detected {
  info: WalletInfo;
  provider: Eip1193;
}

function useWallets(): Detected[] {
  const [wallets, setWallets] = useState<Detected[]>([]);
  useEffect(() => {
    const seen = new Map<string, Detected>();
    const onAnnounce = (e: Event) => {
      const detail = (e as CustomEvent<Detected>).detail;
      if (!detail.info.uuid || seen.has(detail.info.rdns || detail.info.uuid)) return;
      seen.set(detail.info.rdns || detail.info.uuid, detail);
      setWallets([...seen.values()]);
    };
    window.addEventListener('eip6963:announceProvider', onAnnounce);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    // Wallets that predate EIP-6963 only expose window.ethereum.
    const timer = window.setTimeout(() => {
      const legacy = (window as unknown as { ethereum?: Eip1193 }).ethereum;
      if (seen.size === 0 && legacy) {
        setWallets([
          {
            info: { uuid: 'injected', name: 'Browser wallet', icon: '', rdns: 'injected' },
            provider: legacy,
          },
        ]);
      }
    }, 400);
    return () => {
      window.removeEventListener('eip6963:announceProvider', onAnnounce);
      window.clearTimeout(timer);
    };
  }, []);
  return wallets;
}

function errorText(e: unknown): string {
  const code = (e as { code?: number }).code;
  if (code === 4001) return 'You cancelled the request in your wallet.';
  if (code === -32002) return 'Your wallet already has a request open. Check the wallet window.';
  return e instanceof Error ? e.message : 'Something went wrong. Please try again.';
}

export function ConnectWallet({
  label = 'Connect wallet',
  className = '',
}: {
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const wallets = useWallets();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  async function connect(w: Detected) {
    setError(null);
    setBusy(w.info.uuid);
    try {
      const accounts = (await w.provider.request({ method: 'eth_requestAccounts' })) as string[];
      const address = accounts[0];
      if (!address) throw new Error('The wallet returned no account.');
      const chainId = Number(await w.provider.request({ method: 'eth_chainId' }));
      const nonce = await getSignInNonce();
      const now = new Date();
      const message = createSiweMessage({
        domain: window.location.host,
        address: address as `0x${string}`,
        statement:
          'Sign in to AetherPay. This is free, sends no transaction and gives AetherPay no access to your funds.',
        uri: window.location.origin,
        version: '1',
        chainId: Number.isFinite(chainId) && chainId > 0 ? chainId : 1,
        nonce,
        issuedAt: now,
        expirationTime: new Date(now.getTime() + 10 * 60_000),
      });
      const signature = (await w.provider.request({
        method: 'personal_sign',
        params: [toHex(message), address],
      })) as string;
      startTransition(async () => {
        const r = await signInWithWallet(message, signature);
        setError(r.error);
        setBusy(null);
      });
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
        className={className}
      >
        <Wallet className="size-4" aria-hidden />
        {label}
      </button>
      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="connect-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#070b18] p-6 text-[#e6e9f5] shadow-[0_0_80px_-20px_rgba(34,211,238,0.5)]">
            <div className="flex items-center justify-between">
              <h2 id="connect-title" className="text-lg font-semibold">
                Connect a wallet
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => {
                  setOpen(false);
                }}
                className="rounded-md p-1 text-[#8a93b2] hover:text-white"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="mt-1 text-sm text-[#8a93b2]">
              No account or password. You sign one free message to prove the wallet is yours.
            </p>
            <ul className="mt-5 space-y-2">
              {wallets.map((w) => (
                <li key={w.info.uuid}>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => {
                      void connect(w);
                    }}
                    className="flex w-full items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-left text-sm transition-colors hover:border-[#22d3ee] disabled:opacity-60"
                  >
                    {w.info.icon ? (
                      // Wallet-provided icon (data URI from the wallet itself, per EIP-6963).
                      <img src={w.info.icon} alt="" className="size-7 rounded-md" />
                    ) : (
                      <Wallet className="size-7 p-1 text-[#22d3ee]" aria-hidden />
                    )}
                    <span className="flex-1 font-medium">{w.info.name}</span>
                    {busy === w.info.uuid ? (
                      <Loader2 className="size-4 animate-spin text-[#22d3ee]" aria-hidden />
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
            {wallets.length === 0 ? (
              <div className="mt-2 rounded-xl border border-white/10 p-4 text-sm text-[#8a93b2]">
                No browser wallet found. Install{' '}
                <a
                  className="text-[#22d3ee] underline"
                  href="https://metamask.io/download/"
                  target="_blank"
                  rel="noreferrer"
                >
                  MetaMask
                </a>
                ,{' '}
                <a
                  className="text-[#22d3ee] underline"
                  href="https://rabby.io/"
                  target="_blank"
                  rel="noreferrer"
                >
                  Rabby
                </a>{' '}
                or{' '}
                <a
                  className="text-[#22d3ee] underline"
                  href="https://www.coinbase.com/wallet/downloads"
                  target="_blank"
                  rel="noreferrer"
                >
                  Coinbase Wallet
                </a>
                , or open this page in your wallet app&apos;s browser.
              </div>
            ) : null}
            {error ? (
              <p role="alert" className="mt-4 text-sm text-[#f87171]">
                {error}
              </p>
            ) : null}
            <p className="mt-5 text-[11px] text-[#8a93b2]">
              Your keys stay in your wallet. AetherPay never asks for a seed phrase.
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}
