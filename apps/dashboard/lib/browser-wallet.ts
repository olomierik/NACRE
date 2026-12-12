'use client';

/**
 * The wallet that signs for the user:
 * - a browser-extension wallet (window.ethereum);
 * - a phone wallet over WalletConnect, when NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is set
 *   (https://docs.reown.com/advanced/providers/ethereum);
 * - a wallet Privy makes for an email or Google account, when NEXT_PUBLIC_PRIVY_APP_ID is set;
 * - a passkey Coinbase Smart Wallet.
 */
import type { EthereumProvider } from '@walletconnect/ethereum-provider';
import { BRAND } from '@aetherpay/core/brand';
import type { Eip1193 } from '@/components/live-trading';
import { LIVE_CHAINS } from '@/lib/live-chains';

export type WalletKind = 'browser' | 'passkey';

const PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? '';
/** Whether phone wallets can connect. The project ID is public: it ships in the page. */
export const PHONE_WALLETS = /^[0-9a-f]{32}$/.test(PROJECT_ID);
/** Whether people can get a wallet with an email or Google. The app ID is public too. */
export const PRIVY = Boolean(process.env.NEXT_PUBLIC_PRIVY_APP_ID);
/** Set when the last sign-in came from a phone or Privy, so later requests go there too. */
const SIGNER_KEY = 'privex.signer';
type Signer = 'phone' | 'privy';

type PhoneProvider = Awaited<ReturnType<typeof EthereumProvider.init>>;
let phone: Promise<PhoneProvider> | null = null;

/** One provider per page: it restores the saved connection, if there is one. */
function phoneProvider(): Promise<PhoneProvider> {
  phone ??= import('@walletconnect/ethereum-provider')
    .then((m) =>
      m.EthereumProvider.init({
        projectId: PROJECT_ID,
        showQrModal: true,
        qrModalOptions: { themeMode: 'dark' },
        // All optional, so a wallet that lacks one of them can still connect. Ethereum is
        // there for wallets that know none of ours: signing in needs no particular chain.
        optionalChains: [8453, 42161, 4663, 1],
        optionalMethods: [
          'personal_sign',
          'eth_sendTransaction',
          'wallet_switchEthereumChain',
          'wallet_addEthereumChain',
        ],
        optionalEvents: ['accountsChanged', 'chainChanged'],
        rpcMap: Object.fromEntries(Object.entries(LIVE_CHAINS).map(([id, c]) => [id, c.rpc])),
        metadata: {
          name: BRAND,
          description: 'Spending limits for AI agents',
          url: window.location.origin,
          icons: [`${window.location.origin}/icon.svg`],
        },
      }),
    )
    .catch((e: unknown) => {
      phone = null;
      throw e;
    });
  return phone;
}

/** Shows the QR code (or, on a phone, the wallet list) and waits for the wallet. */
async function pair(p: PhoneProvider): Promise<void> {
  // Without a code after 20 s the relay is down or refuses this site's address (the
  // project's allowed domains at dashboard.reown.com), and the window would stay empty.
  const relay = { unreachable: false };
  const timer = window.setTimeout(() => {
    relay.unreachable = true;
    void (p.modal as { close(): Promise<void> } | undefined)?.close();
  }, 20_000);
  const ready = () => {
    window.clearTimeout(timer);
  };
  p.on('display_uri', ready);
  try {
    await p.connect();
  } catch (e) {
    if (relay.unreachable) {
      throw new Error('Phone wallets cannot connect right now. Please use another wallet.');
    }
    // The provider's only sign that the user closed the QR window is this message.
    if (e instanceof Error && e.message.startsWith('Connection request reset')) {
      throw Object.assign(new Error('You closed the QR code.'), { code: 4001 });
    }
    throw e;
  } finally {
    window.clearTimeout(timer);
    p.removeListener('display_uri', ready);
  }
}

/** For signing in: always a new QR code, so another phone or wallet can be chosen. */
export async function connectPhoneWallet(): Promise<Eip1193> {
  const p = await phoneProvider();
  if (p.session) await p.disconnect().catch(() => undefined);
  await pair(p);
  return p;
}

/** For signing in: asks for the email or Google account. */
export async function connectPrivyWallet(): Promise<Eip1193> {
  return (await import('@/lib/privy-wallet')).privyWallet('login');
}

/** Google sends the browser back with this in the address. Privy removes it once read. */
export function returningFromGoogle(): boolean {
  return PRIVY && new URLSearchParams(window.location.search).has('privy_oauth_code');
}

export async function resumePrivyWallet(): Promise<Eip1193> {
  return (await import('@/lib/privy-wallet')).privyWallet('resume');
}

/** Called with how the user signed in; anything but a phone or Privy is their extension. */
export function rememberSigner(id: string): void {
  try {
    if (id === 'phone' || id === 'privy') localStorage.setItem(SIGNER_KEY, id);
    else localStorage.removeItem(SIGNER_KEY);
  } catch {
    // Storage is blocked: later requests use the extension, or ask to scan again.
  }
}

function signer(): Signer | null {
  try {
    const id = localStorage.getItem(SIGNER_KEY);
    if (id === 'phone' && PHONE_WALLETS) return id;
    return id === 'privy' && PRIVY ? id : null;
  } catch {
    return null;
  }
}

/**
 * A wallet for sending a transaction. 'browser' is the one the user signed in with: their
 * extension, their phone, or the wallet Privy made for them.
 */
export async function getWallet(kind: WalletKind): Promise<Eip1193> {
  if (kind === 'passkey') {
    const { createCoinbaseWalletSDK } = await import('@coinbase/wallet-sdk');
    const sdk = createCoinbaseWalletSDK({
      appName: BRAND,
      appLogoUrl: `${window.location.origin}/icon.svg`,
      appChainIds: [8453, 42161],
      preference: { options: 'smartWalletOnly' },
    });
    return sdk.getProvider();
  }
  const signedInWith = signer();
  if (signedInWith === 'privy') return (await import('@/lib/privy-wallet')).privyWallet('use');
  const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum;
  if (eth && signedInWith !== 'phone') return eth;
  if (PHONE_WALLETS) {
    const p = await phoneProvider();
    if (!p.session) await pair(p);
    return p;
  }
  throw new Error('No browser wallet found. Install MetaMask or Rabby, or use a passkey wallet.');
}

export function walletError(e: unknown): string {
  const code = (e as { code?: number }).code;
  if (code === 4001) return 'You cancelled in the wallet.';
  const short = (e as { shortMessage?: string }).shortMessage;
  return short ?? (e instanceof Error ? e.message : 'Something went wrong');
}
