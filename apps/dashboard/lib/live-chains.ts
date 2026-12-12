/** Wallet parameters for the LIVE chains (wallet_addEthereumChain, EIP-3085). */
export const LIVE_CHAINS: Record<number, { name: string; rpc: string; explorer: string }> = {
  8453: {
    name: 'Base',
    rpc: 'https://mainnet.base.org',
    explorer: 'https://basescan.org',
  },
  42161: {
    name: 'Arbitrum One',
    rpc: 'https://arb1.arbitrum.io/rpc',
    explorer: 'https://arbiscan.io',
  },
  4663: {
    name: 'Robinhood Chain',
    rpc: 'https://rpc.mainnet.chain.robinhood.com',
    explorer: 'https://robinhoodchain.blockscout.com',
  },
};
