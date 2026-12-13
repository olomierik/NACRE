/**
 * Chains the dashboard asks wallets to use (wallet_addEthereumChain, EIP-3085): Base for
 * bonds, payouts and plan payments, Base Sepolia for testing, Arbitrum for plan payments.
 */
export const WALLET_CHAINS: Record<number, { name: string; rpc: string; explorer: string }> = {
  8453: {
    name: 'Base',
    rpc: 'https://mainnet.base.org',
    explorer: 'https://basescan.org',
  },
  84532: {
    name: 'Base Sepolia',
    rpc: 'https://sepolia.base.org',
    explorer: 'https://sepolia.basescan.org',
  },
  42161: {
    name: 'Arbitrum One',
    rpc: 'https://arb1.arbitrum.io/rpc',
    explorer: 'https://arbiscan.io',
  },
};
