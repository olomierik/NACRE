'use client';

/**
 * "Connect wallet": browser wallets through EIP-6963 (each wallet announces its own name
 * and icon, https://eips.ethereum.org/EIPS/eip-6963), Privy (email/Google with a created
 * wallet, and WalletConnect) when configured, or the built-in AetherPay wallet created in
 * this browser. Every path ends the same way: the wallet signs a Sign-In with Ethereum
 * message, checked on the server. Signing is free and grants no access to funds.
 */
import { KeyRound, Loader2, Plus, RotateCcw, Wallet, X } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useState, useTransition } from 'react';
import { toHex } from 'viem';
import { createSiweMessage } from 'viem/siwe';
import { getSignInNonce, signInWithWallet } from '@/actions/wallet';
import {
  accountFor,
  forgetWallet,
  newRecoveryPhrase,
  normalizePhrase,
  saveWallet,
  storedWallet,
  unlockWallet,
} from '@/lib/local-wallet';

const PRIVY = Boolean(process.env.NEXT_PUBLIC_PRIVY_APP_ID);
const PrivyConnect = PRIVY
  ? dynamic(() => import('@/components/privy-connect'), { ssr: false })
  : null;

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

/** A text form field's value (FormData also holds files). */
function field(v: FormDataEntryValue | null): string {
  return typeof v === 'string' ? v : '';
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
  next,
  start = 'list',
}: {
  label?: string;
  className?: string;
  /** Path to open after connecting (defaults to /projects). */
  next?: string | undefined;
  /** Open on the wallet list or straight on "Create a wallet". */
  start?: 'list' | 'create';
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'list' | 'create' | 'unlock' | 'restore'>('list');
  const wallets = useWallets();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stored, setStored] = useState<{ address: string } | null>(null);
  const [phrase, setPhrase] = useState('');
  const [, startTransition] = useTransition();

  useEffect(() => {
    if (!open) return;
    setStored(storedWallet());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  /** Builds the SIWE message, has `sign` sign it, and signs in. */
  const signIn = useCallback(
    async (address: string, chainId: number, sign: (message: string) => Promise<string>) => {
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
      const signature = await sign(message);
      startTransition(async () => {
        const r = await signInWithWallet(message, signature, next);
        setError(r.error);
        setBusy(null);
      });
    },
    [next],
  );

  const viaProvider = useCallback(
    async (id: string, provider: Eip1193, known?: string) => {
      setError(null);
      setBusy(id);
      try {
        const address =
          known ?? ((await provider.request({ method: 'eth_requestAccounts' })) as string[])[0];
        if (!address) throw new Error('The wallet returned no account.');
        const chainId = Number(await provider.request({ method: 'eth_chainId' }));
        await signIn(
          address,
          chainId,
          async (message) =>
            (await provider.request({
              method: 'personal_sign',
              params: [toHex(message), address],
            })) as string,
        );
      } catch (e) {
        setError(errorText(e));
        setBusy(null);
      }
    },
    [signIn],
  );

  async function withLocal(id: string, get: () => Promise<ReturnType<typeof accountFor>>) {
    setError(null);
    setBusy(id);
    try {
      const account = await get();
      await signIn(account.address, 1, (message) => account.signMessage({ message }));
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  }

  const row =
    'flex w-full items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-left text-sm transition-colors hover:border-[#22d3ee] disabled:opacity-60';
  const input =
    'w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-sm text-white placeholder:text-[#5b6487] focus:border-[#22d3ee] focus:outline-none';
  const primary =
    'flex w-full items-center justify-center gap-2 rounded-lg bg-[#22d3ee] px-4 py-2.5 text-sm font-semibold text-[#04060c] hover:bg-white disabled:opacity-60';

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setView(start);
          if (start === 'create') setPhrase(newRecoveryPhrase());
          setError(null);
          setOpen(true);
        }}
        className={className}
      >
        {start === 'create' ? (
          <Plus className="size-4" aria-hidden />
        ) : (
          <Wallet className="size-4" aria-hidden />
        )}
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
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/10 bg-[#070b18] p-6 text-left text-[#e6e9f5] shadow-[0_0_80px_-20px_rgba(34,211,238,0.5)]">
            <div className="flex items-center justify-between">
              <h2 id="connect-title" className="text-lg font-semibold">
                {view === 'create'
                  ? 'Create a wallet'
                  : view === 'unlock'
                    ? 'Unlock your wallet'
                    : view === 'restore'
                      ? 'Restore a wallet'
                      : 'Connect a wallet'}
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

            {view === 'list' ? (
              <>
                <p className="mt-1 text-sm text-[#8a93b2]">
                  No account or password. You sign one free message to prove the wallet is yours.
                </p>
                <ul className="mt-5 space-y-2">
                  {stored ? (
                    <li>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => {
                          setView('unlock');
                        }}
                        className={row}
                      >
                        <KeyRound className="size-7 p-1 text-[#22d3ee]" aria-hidden />
                        <span className="flex-1">
                          <span className="block font-medium">AetherPay wallet</span>
                          <span className="block font-mono text-xs text-[#8a93b2]">
                            {stored.address.slice(0, 6)}…{stored.address.slice(-4)} · this browser
                          </span>
                        </span>
                      </button>
                    </li>
                  ) : null}
                  {wallets.map((w) => (
                    <li key={w.info.uuid}>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => {
                          void viaProvider(w.info.uuid, w.provider);
                        }}
                        className={row}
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
                  {PrivyConnect ? (
                    <li>
                      <PrivyConnect
                        disabled={busy !== null}
                        onWallet={(p, address) => {
                          void viaProvider('privy', p, address);
                        }}
                      />
                    </li>
                  ) : null}
                </ul>
                {wallets.length === 0 && !PrivyConnect ? (
                  <p className="mt-3 text-xs text-[#8a93b2]">
                    No browser wallet found. Create one below, or install{' '}
                    <a
                      className="text-[#22d3ee] underline"
                      href="https://metamask.io/download/"
                      target="_blank"
                      rel="noreferrer"
                    >
                      MetaMask
                    </a>{' '}
                    or{' '}
                    <a
                      className="text-[#22d3ee] underline"
                      href="https://rabby.io/"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Rabby
                    </a>
                    .
                  </p>
                ) : null}
                <div className="mt-5 border-t border-white/10 pt-5">
                  <p className="text-xs tracking-wider text-[#5b6487] uppercase">
                    New to crypto wallets?
                  </p>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setPhrase(newRecoveryPhrase());
                        setError(null);
                        setView('create');
                      }}
                      className="flex items-center justify-center gap-2 rounded-lg bg-[#22d3ee] px-3 py-2.5 text-sm font-semibold text-[#04060c] hover:bg-white"
                    >
                      <Plus className="size-4" aria-hidden /> Create a wallet
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setView('restore');
                      }}
                      className="flex items-center justify-center gap-2 rounded-lg border border-white/15 px-3 py-2.5 text-sm hover:border-[#22d3ee]"
                    >
                      <RotateCcw className="size-4" aria-hidden /> Restore
                    </button>
                  </div>
                </div>
              </>
            ) : null}

            {view === 'create' ? (
              <form
                className="mt-3 space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  const pw = field(f.get('password'));
                  if (pw !== field(f.get('password2'))) {
                    setError('The passwords do not match');
                    return;
                  }
                  if (f.get('saved') !== 'on') {
                    setError('Confirm you have written the recovery phrase down');
                    return;
                  }
                  void withLocal('create', async () => {
                    await saveWallet(phrase, pw);
                    return accountFor(phrase);
                  });
                }}
              >
                <p className="text-sm text-[#8a93b2]">
                  Your wallet is created here, in this browser. Write these 12 words down in order
                  and keep them offline: they are the only way to recover the wallet. AetherPay
                  never sees them.
                </p>
                <ol className="grid grid-cols-3 gap-2 rounded-xl border border-[#22d3ee]/30 bg-black/40 p-3 font-mono text-sm">
                  {phrase.split(' ').map((w, i) => (
                    <li key={`${String(i)}-${w}`} className="rounded bg-white/[0.04] px-2 py-1">
                      <span className="mr-1 text-[#5b6487]">{i + 1}.</span>
                      {w}
                    </li>
                  ))}
                </ol>
                <p className="font-mono text-xs text-[#8a93b2]">
                  Address: {accountFor(phrase).address}
                </p>
                <input
                  name="password"
                  type="password"
                  minLength={8}
                  required
                  placeholder="Password for this browser (8+ characters)"
                  className={input}
                  autoComplete="new-password"
                />
                <input
                  name="password2"
                  type="password"
                  minLength={8}
                  required
                  placeholder="Repeat password"
                  className={input}
                  autoComplete="new-password"
                />
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="saved" className="mt-1" />I wrote the 12 words down.
                  I understand nobody can recover them for me.
                </label>
                <button className={primary} disabled={busy !== null}>
                  {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                  Create wallet and connect
                </button>
              </form>
            ) : null}

            {view === 'unlock' && stored ? (
              <form
                className="mt-3 space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  const pw = field(new FormData(e.currentTarget).get('password'));
                  void withLocal('unlock', () => unlockWallet(pw));
                }}
              >
                <p className="font-mono text-sm text-[#8a93b2]">{stored.address}</p>
                <input
                  name="password"
                  type="password"
                  required
                  placeholder="Password"
                  className={input}
                  autoComplete="current-password"
                />
                <button className={primary} disabled={busy !== null}>
                  {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                  Unlock and connect
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (
                      window.confirm(
                        'Remove this wallet from this browser? You can restore it only with its 12 words.',
                      )
                    ) {
                      forgetWallet();
                      setStored(null);
                      setView('list');
                    }
                  }}
                  className="text-xs text-[#8a93b2] underline-offset-2 hover:text-white hover:underline"
                >
                  Remove from this browser
                </button>
              </form>
            ) : null}

            {view === 'restore' ? (
              <form
                className="mt-3 space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  const p = normalizePhrase(field(f.get('phrase')));
                  if (!p) {
                    setError('Enter the 12 or 24 recovery words, separated by spaces');
                    return;
                  }
                  const pw = field(f.get('password'));
                  void withLocal('restore', async () => {
                    await saveWallet(p, pw);
                    return accountFor(p);
                  });
                }}
              >
                <p className="text-sm text-[#8a93b2]">
                  Enter the recovery words of a wallet you created here. They stay in this browser.
                </p>
                <textarea
                  name="phrase"
                  required
                  rows={3}
                  autoComplete="off"
                  spellCheck={false}
                  className={input}
                  placeholder="word1 word2 …"
                />
                <input
                  name="password"
                  type="password"
                  minLength={8}
                  required
                  placeholder="New password for this browser"
                  className={input}
                  autoComplete="new-password"
                />
                <button className={primary} disabled={busy !== null}>
                  {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                  Restore and connect
                </button>
              </form>
            ) : null}

            {view !== 'list' ? (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setView('list');
                }}
                className="mt-4 text-sm text-[#8a93b2] hover:text-white"
              >
                ← Other ways to connect
              </button>
            ) : null}
            {error ? (
              <p role="alert" className="mt-4 text-sm text-[#f87171]">
                {error}
              </p>
            ) : null}
            <p className="mt-5 text-[11px] text-[#8a93b2]">
              Non-custodial: your keys stay with you. AetherPay never receives a recovery phrase or
              private key.
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}
