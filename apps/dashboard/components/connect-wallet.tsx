'use client';

/**
 * "Connect wallet":
 * - Coinbase Smart Wallet: a passkey wallet created in seconds (Face ID / fingerprint), no
 *   seed phrase, keys held by the user's device (https://www.smartwallet.dev/). Its sign-in
 *   signature is ERC-6492, checked on chain by lib/siwe.ts.
 * - browser wallets through EIP-6963 (each wallet announces its own name and icon,
 *   https://eips.ethereum.org/EIPS/eip-6963);
 * - phone wallets over WalletConnect (a QR code), when configured;
 * - Privy (email/Google with a created wallet) when configured.
 * The old built-in browser wallet can still be unlocked so existing users keep access, but
 * no new one can be created. Every path ends the same way: the wallet signs a Sign-In with
 * Ethereum message, checked on the server. Signing is free and grants no access to funds.
 */
import { BRAND } from '@aetherpay/core/brand';
import { Fingerprint, KeyRound, Loader2, Mail, Smartphone, Wallet, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { createPortal } from 'react-dom';
import { toHex } from 'viem';
import { createSiweMessage } from 'viem/siwe';
import { getSignInNonce, signInWithWallet } from '@/actions/wallet';
import {
  connectPhoneWallet,
  connectPrivyWallet,
  rememberSigner,
  resumePrivyWallet,
  returningFromGoogle,
} from '@/lib/browser-wallet';
import { PHONE_WALLETS, PRIVY } from '@/lib/wallet-options';
import { forgetWallet, storedWallet, unlockWallet } from '@/lib/local-wallet';

/** Several connect buttons can be on a page; only one finishes a sign-in from Google. */
let googleHandled = false;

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

/** Coinbase Smart Wallet (passkeys), loaded only when chosen. Base first, then Arbitrum. */
async function smartWalletProvider(): Promise<Eip1193> {
  const { createCoinbaseWalletSDK } = await import('@coinbase/wallet-sdk');
  const sdk = createCoinbaseWalletSDK({
    appName: BRAND,
    appLogoUrl: `${window.location.origin}/icon.svg`,
    appChainIds: [8453, 42161],
    preference: { options: 'smartWalletOnly' },
  });
  return sdk.getProvider();
}

/** A connected passkey wallet with its sign-in message ready, waiting for a click to sign. */
interface PendingSignIn {
  provider: Eip1193;
  address: string;
  message: string;
}

/** The free Sign-In with Ethereum message for this site, with a fresh server nonce. */
async function signInMessage(address: string, chainId: number): Promise<string> {
  const nonce = await getSignInNonce();
  const now = new Date();
  return createSiweMessage({
    domain: window.location.host,
    address: address as `0x${string}`,
    statement: `Sign in to ${BRAND}. This is free, sends no transaction and gives ${BRAND} no access to your funds.`,
    uri: window.location.origin,
    version: '1',
    chainId: Number.isFinite(chainId) && chainId > 0 ? chainId : 1,
    nonce,
    issuedAt: now,
    expirationTime: new Date(now.getTime() + 10 * 60_000),
  });
}

function personalSign(provider: Eip1193, message: string, address: string): Promise<string> {
  return provider.request({
    method: 'personal_sign',
    params: [toHex(message), address],
  }) as Promise<string>;
}

function loadPrivy() {
  if (PRIVY) void import('@/lib/privy-wallet').catch(() => undefined);
}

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
  direct = false,
}: {
  label?: string;
  className?: string;
  /** Open Privy (Google, email or a wallet) at once; every other way stays one click away. */
  direct?: boolean;
  /** Path to open after connecting (defaults to /projects). */
  next?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'list' | 'unlock' | 'sign' | 'privy'>('list');
  const wallets = useWallets();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stored, setStored] = useState<{ address: string } | null>(null);
  const [pending, setPending] = useState<PendingSignIn | null>(null);
  const [, startTransition] = useTransition();
  /** Bumped when the window opens or closes, so an abandoned attempt cannot act later. */
  const attempt = useRef(0);

  useEffect(() => {
    attempt.current += 1;
    setBusy(null);
    setPending(null);
    if (!open) return;
    setStored(storedWallet());
    // Load the passkey wallet now, so its first pop-up opens straight from the click.
    void import('@coinbase/wallet-sdk').catch(() => undefined);
    // Privy is large: start loading it before it is chosen.
    loadPrivy();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const submit = useCallback(
    (id: string, message: string, signature: string) => {
      rememberSigner(id);
      startTransition(async () => {
        const r = await signInWithWallet(message, signature, next);
        // Only reached when the sign-in was refused: the nonce may be spent, so start over.
        setPending(null);
        setView((v) => (v === 'privy' ? v : 'list'));
        setError(r.error);
        setBusy(null);
      });
    },
    [next],
  );

  /** Runs one step of a sign-in; `current()` is false once the window was closed. */
  const run = useCallback(async (id: string, step: (current: () => boolean) => Promise<void>) => {
    const mine = attempt.current;
    const current = () => attempt.current === mine;
    setError(null);
    setBusy(id);
    try {
      await step(current);
    } catch (e) {
      if (!current()) return;
      // 4100 (EIP-1193 unauthorized): the wallet forgot this site, so connect again.
      if ((e as { code?: number }).code === 4100) {
        setPending(null);
        setView('list');
      }
      setError(errorText(e));
      setBusy(null);
    }
  }, []);

  function viaProvider(id: string, wallet: Eip1193 | (() => Promise<Eip1193>)) {
    return run(id, async (current) => {
      const provider = typeof wallet === 'function' ? await wallet() : wallet;
      if (!current()) return;
      const address = ((await provider.request({ method: 'eth_requestAccounts' })) as string[])[0];
      if (!address) throw new Error('The wallet returned no account.');
      const chainId = Number(await provider.request({ method: 'eth_chainId' }));
      const message = await signInMessage(address, chainId);
      if (!current()) return;
      const signature = await personalSign(provider, message, address);
      if (!current()) return;
      submit(id, message, signature);
    });
  }

  // Google left this page and came back: open the window again and finish signing in.
  const resume = useRef(false);
  /** Set by a click on a `direct` button: start Privy once the window is open. */
  const straight = useRef(false);
  useEffect(() => {
    if (googleHandled || !returningFromGoogle()) return;
    googleHandled = true;
    resume.current = true;
    setOpen(true);
  }, []);
  // After the effect above that starts a fresh attempt whenever the window opens.
  useEffect(() => {
    if (!open) return;
    if (resume.current) {
      resume.current = false;
      setView('privy');
      void viaProvider('privy', resumePrivyWallet);
    } else if (straight.current) {
      straight.current = false;
      void viaProvider('privy', connectPrivyWallet);
    }
  });

  /**
   * The passkey wallet opens one pop-up to connect and another to sign. Browsers block a
   * pop-up that does not come from a click, so signing waits for its own button, unless the
   * first click still counts (a returning wallet connects without a pop-up).
   */
  function viaSmartWallet() {
    return run('smart', async (current) => {
      const provider = await smartWalletProvider();
      const address = ((await provider.request({ method: 'eth_requestAccounts' })) as string[])[0];
      if (!address) throw new Error('The wallet returned no account.');
      const chainId = Number(await provider.request({ method: 'eth_chainId' }));
      const message = await signInMessage(address, chainId);
      if (!current()) return;
      setPending({ provider, address, message });
      setView('sign');
      const activation = (navigator as { userActivation?: UserActivation }).userActivation;
      if (!activation?.isActive) {
        setBusy(null);
        return;
      }
      const signature = await personalSign(provider, message, address);
      if (current()) submit('smart', message, signature);
    });
  }

  function signPending(p: PendingSignIn) {
    return run('sign', async (current) => {
      const signature = await personalSign(p.provider, p.message, p.address);
      if (current()) submit('smart', p.message, signature);
    });
  }

  function unlockLegacy(password: string) {
    return run('unlock', async (current) => {
      const account = await unlockWallet(password);
      const message = await signInMessage(account.address, 1);
      const signature = await account.signMessage({ message });
      if (current()) submit('unlock', message, signature);
    });
  }

  const row =
    'flex w-full items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-left text-sm transition-colors hover:border-[#5fdcec] disabled:opacity-60';
  const input =
    'w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-sm text-white placeholder:text-[#74878d] focus:border-[#5fdcec] focus:outline-none';
  const primary = 'btn btn-solid w-full';

  return (
    <>
      <button
        type="button"
        onPointerEnter={direct ? loadPrivy : undefined}
        onClick={() => {
          straight.current = direct && PRIVY;
          setView(direct && PRIVY ? 'privy' : 'list');
          setError(null);
          setOpen(true);
        }}
        className={className}
      >
        {direct ? null : <Wallet className="size-4" aria-hidden />}
        {label}
      </button>
      {/* In <body>, so the window covers the sidebar and the page alike. */}
      {open
        ? createPortal(
            <div
              className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 sm:items-center sm:p-4"
              role="dialog"
              aria-modal="true"
              aria-labelledby="connect-title"
              onClick={(e) => {
                if (e.target === e.currentTarget) setOpen(false);
              }}
            >
              <div className="max-h-[92dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-2xl border border-white/10 bg-[#0b1215] p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:rounded-2xl sm:p-6 text-left text-[#eef4f4] shadow-[0_0_80px_-20px_rgba(34,211,238,0.5)]">
                <div className="flex items-center justify-between">
                  <h2 id="connect-title" className="text-lg font-semibold">
                    {view === 'unlock'
                      ? 'Unlock your browser wallet'
                      : view === 'sign'
                        ? 'Wallet connected'
                        : view === 'privy'
                          ? `Open ${BRAND}`
                          : 'Connect a wallet'}
                  </h2>
                  <button
                    type="button"
                    aria-label="Close"
                    onClick={() => {
                      setOpen(false);
                    }}
                    className="rounded-md p-1 text-[#93a5aa] hover:text-white"
                  >
                    <X className="size-4" />
                  </button>
                </div>

                {view === 'sign' && pending ? (
                  <div className="mt-1 space-y-4">
                    <p className="text-sm text-[#93a5aa]">
                      One last step: sign a free message to prove{' '}
                      <span className="font-mono text-[#eef4f4]">
                        {pending.address.slice(0, 6)}…{pending.address.slice(-4)}
                      </span>{' '}
                      is yours. It sends no transaction.
                    </p>
                    <button
                      type="button"
                      autoFocus
                      disabled={busy !== null}
                      onClick={() => {
                        void signPending(pending);
                      }}
                      className={primary}
                    >
                      {busy !== null ? (
                        <Loader2 className="size-4 animate-spin" aria-hidden />
                      ) : (
                        <Fingerprint className="size-4" aria-hidden />
                      )}
                      {busy !== null ? 'Waiting for your passkey…' : 'Sign in'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        attempt.current += 1;
                        setBusy(null);
                        setError(null);
                        setPending(null);
                        setView('list');
                      }}
                      className="block text-sm text-[#93a5aa] hover:text-white"
                    >
                      ← Other ways to connect
                    </button>
                  </div>
                ) : null}

                {view === 'privy' ? (
                  <div className="mt-2 space-y-4">
                    <p className="text-sm text-[#93a5aa]" role="status">
                      {busy !== null
                        ? 'Continue in the Privy window: Google, email or your own wallet. Then approve one free signature.'
                        : 'Sign in with Google, an email or your own wallet.'}
                    </p>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => {
                        void viaProvider('privy', connectPrivyWallet);
                      }}
                      className={primary}
                    >
                      {busy !== null ? (
                        <Loader2 className="size-4 animate-spin" aria-hidden />
                      ) : null}
                      {busy !== null ? 'Opening sign-in…' : 'Continue with Privy'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        attempt.current += 1;
                        setBusy(null);
                        setError(null);
                        setView('list');
                      }}
                      className="block w-full text-center text-sm text-[#93a5aa] hover:text-white"
                    >
                      Passkey, phone wallet and other ways
                    </button>
                  </div>
                ) : null}

                {view === 'list' ? (
                  <>
                    <p className="mt-1 text-sm text-[#93a5aa]">
                      No account or password. You sign one free message to prove the wallet is
                      yours.
                    </p>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => {
                        void viaSmartWallet();
                      }}
                      className="mt-5 flex w-full items-center gap-3 rounded-xl border border-[#5fdcec]/60 bg-[#5fdcec]/10 px-4 py-3 text-left text-sm transition-colors hover:bg-[#5fdcec]/20 disabled:opacity-60"
                    >
                      <Fingerprint className="size-7 p-1 text-[#5fdcec]" aria-hidden />
                      <span className="flex-1">
                        <span className="block font-medium">Passkey wallet</span>
                        <span className="block text-xs text-[#93a5aa]">
                          New to crypto? Create one with Face ID or fingerprint. No seed phrase.
                        </span>
                      </span>
                      {busy === 'smart' ? (
                        <Loader2 className="size-4 animate-spin text-[#5fdcec]" aria-hidden />
                      ) : null}
                    </button>
                    <ul className="mt-2 space-y-2">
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
                              <Wallet className="size-7 p-1 text-[#5fdcec]" aria-hidden />
                            )}
                            <span className="flex-1 font-medium">{w.info.name}</span>
                            {busy === w.info.uuid ? (
                              <Loader2 className="size-4 animate-spin text-[#5fdcec]" aria-hidden />
                            ) : null}
                          </button>
                        </li>
                      ))}
                      {PHONE_WALLETS ? (
                        <li>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => {
                              void viaProvider('phone', connectPhoneWallet);
                            }}
                            className={row}
                          >
                            <Smartphone className="size-7 p-1 text-[#5fdcec]" aria-hidden />
                            <span className="flex-1">
                              <span className="block font-medium">Phone wallet</span>
                              <span className="block text-xs text-[#93a5aa]">
                                {busy === 'phone'
                                  ? 'Approve twice on your phone: connect, then sign in.'
                                  : 'MetaMask, Trust Wallet, Rainbow and others. Scan a code, or open the app.'}
                              </span>
                            </span>
                            {busy === 'phone' ? (
                              <Loader2 className="size-4 animate-spin text-[#5fdcec]" aria-hidden />
                            ) : null}
                          </button>
                        </li>
                      ) : null}
                      {PRIVY ? (
                        <li>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => {
                              void viaProvider('privy', connectPrivyWallet);
                            }}
                            className={row}
                          >
                            <Mail className="size-7 p-1 text-[#ffc27a]" aria-hidden />
                            <span className="flex-1">
                              <span className="block font-medium">Google, email or wallet</span>
                              <span className="block text-xs text-[#93a5aa]">
                                Through Privy. Makes a wallet for you if you have none.
                              </span>
                            </span>
                            {busy === 'privy' ? (
                              <Loader2 className="size-4 animate-spin text-[#5fdcec]" aria-hidden />
                            ) : null}
                          </button>
                        </li>
                      ) : null}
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
                            <KeyRound className="size-7 p-1 text-[#93a5aa]" aria-hidden />
                            <span className="flex-1">
                              <span className="block font-medium">Browser wallet (old)</span>
                              <span className="block font-mono text-xs text-[#93a5aa]">
                                {stored.address.slice(0, 6)}…{stored.address.slice(-4)} · this
                                browser
                              </span>
                            </span>
                          </button>
                        </li>
                      ) : null}
                    </ul>
                    {wallets.length === 0 && !PRIVY && !PHONE_WALLETS ? (
                      <p className="mt-3 text-xs text-[#93a5aa]">
                        Already use crypto? Install{' '}
                        <a
                          className="text-[#5fdcec] underline"
                          href="https://metamask.io/download/"
                          target="_blank"
                          rel="noreferrer"
                        >
                          MetaMask
                        </a>{' '}
                        or{' '}
                        <a
                          className="text-[#5fdcec] underline"
                          href="https://rabby.io/"
                          target="_blank"
                          rel="noreferrer"
                        >
                          Rabby
                        </a>
                        , then reload.
                      </p>
                    ) : null}
                  </>
                ) : null}

                {view === 'unlock' && stored ? (
                  <form
                    className="mt-3 space-y-4"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void unlockLegacy(field(new FormData(e.currentTarget).get('password')));
                    }}
                  >
                    <p className="text-sm text-[#93a5aa]">
                      Browser wallets are being retired: they live in this browser only. After
                      signing in, move your funds to a passkey wallet or MetaMask, or import your 12
                      words into one of them.
                    </p>
                    <p className="font-mono text-sm text-[#93a5aa]">{stored.address}</p>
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
                            'Remove this wallet from this browser? You can restore it only with its 12 words, in another wallet app.',
                          )
                        ) {
                          forgetWallet();
                          setStored(null);
                          setView('list');
                        }
                      }}
                      className="text-xs text-[#93a5aa] underline-offset-2 hover:text-white hover:underline"
                    >
                      Remove from this browser
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setView('list');
                      }}
                      className="block text-sm text-[#93a5aa] hover:text-white"
                    >
                      ← Other ways to connect
                    </button>
                  </form>
                ) : null}

                {error ? (
                  <p role="alert" className="mt-4 text-sm text-[#f87171]">
                    {error}
                  </p>
                ) : null}
                <p className="mt-5 text-[11px] text-[#93a5aa]">
                  Non-custodial: your keys stay with you. {BRAND} never receives a recovery phrase
                  or private key.
                </p>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
