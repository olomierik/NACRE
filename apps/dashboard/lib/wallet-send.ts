'use client';

import { getWallet, type WalletKind } from '@/lib/browser-wallet';
import { switchChain, waitForReceipt } from '@/lib/eip1193';

export interface WalletTx {
  to: string;
  data: string;
  /** Shown while the wallet is open, e.g. "Approve USDC". */
  label?: string;
}

/**
 * Sends transactions one after another from the user's wallet on one chain and waits for
 * each to succeed. Returns the account and the transaction hashes.
 */
export async function sendFromWallet(
  kind: WalletKind,
  chainId: number,
  txs: readonly WalletTx[],
  onStep?: (label: string) => void,
): Promise<{ from: string; hashes: string[] }> {
  const eth = await getWallet(kind);
  const [from] = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
  if (!from) throw new Error('Connect a wallet account');
  await switchChain(eth, chainId);
  const hashes: string[] = [];
  for (const tx of txs) {
    onStep?.(tx.label ?? 'Confirm in your wallet');
    const hash = (await eth.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: tx.to, data: tx.data }],
    })) as string;
    if (!(await waitForReceipt(eth, hash))) {
      throw new Error(`${tx.label ?? 'The transaction'} failed on chain.`);
    }
    hashes.push(hash);
  }
  return { from, hashes };
}
