'use client';

/**
 * The wallet that signs for the user:
 * - a browser-extension wallet (window.ethereum);
 * - a phone wallet over WalletConnect, when NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is set
 *   (https://docs.reown.com/advanced/providers/ethereum);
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
/** Set when the last sign-in came from a phone, so later requests go there too. */
const PHONE_KEY = 'privex.phone-wallet';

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

export function rememberPhoneWallet(on: boolean): void {
  try {
    if (on) localStorage.setItem(PHONE_KEY, '1');
    else localStorage.removeItem(PHONE_KEY);
  } catch {
    // Storage is blocked: later requests use the extension, or ask to scan again.
  }
}

function signedInByPhone(): boolean {
  try {
    return PHONE_WALLETS && localStorage.getItem(PHONE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * A wallet for sending a transaction. 'browser' is the one the user signed in with: their
 * extension, or their phone.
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
  const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum;
  if (eth && !signedInByPhone()) return eth;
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
