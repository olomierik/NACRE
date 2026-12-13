/** Minimal EIP-1193 helpers for browser wallets (the page never sees keys). */
import { WALLET_CHAINS } from '@/lib/wallet-chains';

export interface Eip1193 {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

export async function switchChain(eth: Eip1193, chainId: number) {
  const hex = `0x${chainId.toString(16)}`;
  const c = WALLET_CHAINS[chainId];
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
  } catch (e) {
    // 4902: the wallet does not know this chain yet.
    if ((e as { code?: number }).code !== 4902 || !c) throw e;
    await eth.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: hex,
          chainName: c.name,
          nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
          rpcUrls: [c.rpc],
          blockExplorerUrls: [c.explorer],
        },
      ],
    });
  }
}

export async function waitForReceipt(p: Eip1193, hash: string): Promise<boolean> {
  for (let i = 0; i < 90; i++) {
    const r = (await p.request({ method: 'eth_getTransactionReceipt', params: [hash] })) as {
      status?: string;
    } | null;
    if (r?.status) return r.status === '0x1';
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error('The transaction was not mined in 3 minutes');
}
