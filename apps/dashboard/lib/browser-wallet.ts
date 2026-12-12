'use client';

import { BRAND } from '@aetherpay/core/brand';
import type { Eip1193 } from '@/components/live-trading';

export type WalletKind = 'browser' | 'passkey';

/** A wallet for sending a transaction: the injected browser wallet or a passkey Smart Wallet. */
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
  if (!eth)
    throw new Error('No browser wallet found. Install MetaMask or Rabby, or use a passkey wallet.');
  return eth;
}

export function walletError(e: unknown): string {
  const code = (e as { code?: number }).code;
  if (code === 4001) return 'You cancelled in the wallet.';
  const short = (e as { shortMessage?: string }).shortMessage;
  return short ?? (e instanceof Error ? e.message : 'Something went wrong');
}
